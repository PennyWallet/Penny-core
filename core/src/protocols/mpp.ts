/**
 * MPP charge adapter: read a `WWW-Authenticate: Payment` challenge, pick the one Penny can pay, attach the
 * stored credential on retry, and read `Payment-Receipt`. Encoding and decoding are the official MPP
 * library's (`mppx`); this file only selects and normalizes (Constraints.md §3.2).
 *
 * Penny pays the sponsored pull mode only: the server pays the fee and submits the transaction, and the
 * wallet signs one auth entry, exactly as for x402 (D38).
 *
 * Roadmap: R3.06 · Req: PAY1 · Design: ARCHITECTURE.md §6.2, Decision.md D38
 */
import { Challenge, Receipt as MppReceipt } from 'mppx';
import { z } from 'zod';
import { TESTNET, TESTNET_USDC } from '../config/networks.js';
import { PennyError } from '../errors.js';
import { parseAmount } from '../money/amount.js';
import type { Asset, EpochMs, Network, PaymentRequest, Receipt, SignedPayment } from '../types.js';
import type { ProtocolAdapter } from './types.js';
import { originParts } from './url.js';

/** The fields Penny relies on (the Stellar charge request). Anything else is ignored, never trusted. */
const chargeSchema = z.object({
  amount: z.string(),
  currency: z.string(),
  recipient: z.string(),
  description: z.string().optional(),
  methodDetails: z.object({
    network: z.string(),
    feePayer: z.boolean().optional(),
    credentialTypes: z.array(z.string()).optional(),
  }),
});
type Charge = z.infer<typeof chargeSchema>;

/** What the builder needs later: the challenge to answer, exactly as the server sent it. */
export interface MppRaw {
  challenge: Challenge.Challenge;
}

export interface MppAdapterOptions {
  network?: Network;
  supportedAssets?: readonly Asset[];
  now: () => EpochMs;
  newId: () => string;
}

export function createMppAdapter(opts: MppAdapterOptions): ProtocolAdapter {
  const network = opts.network ?? TESTNET;
  const assets = opts.supportedAssets ?? [TESTNET_USDC];
  const assetOf = (c: Charge) => assets.find((a) => a.contract === c.currency);
  const payable = (c: Charge): boolean =>
    c.methodDetails.network === network &&
    c.methodDetails.feePayer === true &&
    (c.methodDetails.credentialTypes?.includes('transaction') ?? true) &&
    assetOf(c) !== undefined;

  return {
    id: 'mpp',

    detect: (res: Response): boolean =>
      res.status === 402 && /(?:^|,)\s*payment\s/i.test(res.headers.get('www-authenticate') ?? ''),

    async parse(res: Response, finalUrl: string): Promise<PaymentRequest> {
      let challenges: Challenge.Challenge[];
      try {
        challenges = Challenge.fromResponseList(res);
      } catch (cause) {
        throw new PennyError('INVALID_REQUEST', 'Unreadable MPP challenge', { cause });
      }
      const charges = challenges.flatMap((challenge) => {
        if (challenge.method !== 'stellar' || challenge.intent !== 'charge') return [];
        const parsed = chargeSchema.safeParse(challenge.request);
        return parsed.success ? [{ challenge, charge: parsed.data }] : [];
      });
      const chosen = charges.find(({ charge }) => payable(charge));
      const asset = chosen === undefined ? undefined : assetOf(chosen.charge);
      if (chosen === undefined || asset === undefined) {
        const offered = challenges.map((c) => `${c.method} ${c.intent}`).join('; ') || 'nothing';
        throw new PennyError(
          'NO_COMPATIBLE_OPTION',
          `No payable MPP charge (needs testnet USDC with the server paying the fee). Offered: ${offered}`,
        );
      }

      const { challenge, charge } = chosen;
      const { origin, resourceUrl, displayDomain } = originParts(finalUrl);
      const now = opts.now();
      const raw: MppRaw = { challenge };
      const request: PaymentRequest = {
        id: opts.newId(),
        protocol: 'mpp',
        network,
        resourceUrl,
        origin,
        displayDomain,
        asset,
        amount: parseAmount(charge.amount),
        payTo: charge.recipient,
        raw,
        createdAt: now,
      };
      const description = challenge.description ?? charge.description;
      if (description !== undefined && description !== '') request.description = description;
      if (challenge.expires !== undefined) {
        const expiresAt = Date.parse(challenge.expires);
        // An unreadable date parses to NaN, which is not above zero.
        if (!(expiresAt > 0))
          throw new PennyError('INVALID_REQUEST', 'MPP challenge has an unreadable expiry');
        request.expiresAt = expiresAt;
        request.timeoutSeconds = Math.max(1, Math.floor((expiresAt - now) / 1000));
      }
      return request;
    },

    buildRetry(_req: PaymentRequest, signed: SignedPayment, init: RequestInit): RequestInit {
      const headers = new Headers(init.headers);
      for (const [name, value] of Object.entries(signed.retryHeaders)) headers.set(name, value);
      return { ...init, headers };
    },

    parseReceipt(res: Response): Partial<Receipt> {
      if (res.headers.has('payment-receipt')) {
        try {
          const { reference } = MppReceipt.fromResponse(res);
          const out: Partial<Receipt> = { status: res.ok ? 'settled' : 'paid_not_delivered' };
          if (/^[0-9a-f]{64}$/i.test(reference)) out.txHash = reference.toLowerCase();
          return out;
        } catch {
          return { status: 'unknown' };
        }
      }
      // A second 402 means the merchant refused the payment; nothing was settled.
      if (res.status === 402) return { status: 'failed', failureReason: 'MERCHANT_REJECTED' };
      // No proof either way: reconcile later by the signature's nonce rather than guess (FLOW.md §4.2).
      return { status: 'unknown' };
    },
  };
}
