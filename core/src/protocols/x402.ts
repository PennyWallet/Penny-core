/**
 * x402 adapter: decode a 402, pick the one option Penny can pay, attach the stored payment header on retry,
 * and read the settlement header. Encoding and decoding are the library's (`@x402/core`); this file only
 * selects and normalizes (Constraints.md §3.2).
 *
 * Roadmap: R3.05, R9.77 · Req: PAY1 · Design: ARCHITECTURE.md §6.2 · Header names: docs/spike-notes.md V4
 */
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { z } from 'zod';
import { TESTNET, TESTNET_USDC } from '../config/networks.js';
import { PennyError, type PennyErrorCode } from '../errors.js';
import { parseAmount } from '../money/amount.js';
import type { Asset, EpochMs, Network, PaymentRequest, Receipt, SignedPayment } from '../types.js';
import type { ProtocolAdapter } from './types.js';
import { originParts } from './url.js';

const PAYMENT_REQUIRED = 'PAYMENT-REQUIRED';
const PAYMENT_RESPONSE = 'PAYMENT-RESPONSE';

/** The fields Penny relies on. Anything else in the merchant's JSON is ignored, never trusted. */
const optionSchema = z.object({
  scheme: z.string(),
  network: z.string(),
  asset: z.string(),
  payTo: z.string(),
  // v2 says `amount`; v1 said `maxAmountRequired`.
  amount: z.string().optional(),
  maxAmountRequired: z.string().optional(),
  maxTimeoutSeconds: z.number().int().positive().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});
const paymentRequiredSchema = z.object({
  x402Version: z.number().int(),
  accepts: z.array(z.unknown()),
  resource: z.object({ description: z.string().optional() }).optional(),
  description: z.string().optional(),
});
const settleSchema = z.object({
  success: z.boolean(),
  transaction: z.string().optional(),
  errorReason: z.string().optional(),
});

/** The official Stellar facilitator's own codes for a wallet it won't settle for. Any other text is ignored. */
const REFUSALS: ReadonlyMap<unknown, PennyErrorCode> = new Map<unknown, PennyErrorCode>([
  ['invalid_exact_stellar_payload_event_not_transfer', 'WALLET_NOT_ACCEPTED'],
  ['invalid_exact_stellar_payload_fee_exceeds_maximum', 'FEE_TOO_HIGH'],
]);

export type X402Option = z.infer<typeof optionSchema>;
/** What the signer needs later: the decoded 402 and the option that was selected. */
export interface X402Raw {
  paymentRequired: unknown;
  accepted: X402Option;
}

export interface X402AdapterOptions {
  network?: Network;
  supportedAssets?: readonly Asset[];
  now: () => EpochMs;
  newId: () => string;
}

export function createX402Adapter(opts: X402AdapterOptions): ProtocolAdapter {
  const network = opts.network ?? TESTNET;
  const assets = opts.supportedAssets ?? [TESTNET_USDC];
  // A client with no schemes registered: used only for the library's 402 and settle decoding.
  const http = new x402HTTPClient(new x402Client());

  /** Why the shop's facilitator said no, in the 402 that answers a payment. */
  const refusal = (res: Response): PennyErrorCode | undefined => {
    try {
      return REFUSALS.get(http.getPaymentRequiredResponse((name) => res.headers.get(name)).error);
    } catch {
      return undefined;
    }
  };

  return {
    id: 'x402',

    detect(res: Response): boolean {
      if (res.status !== 402) return false;
      if (res.headers.has(PAYMENT_REQUIRED)) return true;
      // v1 sends the requirements as a JSON body; MPP announces itself with WWW-Authenticate instead.
      const isMpp = /^\s*payment\b/i.test(res.headers.get('www-authenticate') ?? '');
      return !isMpp && (res.headers.get('content-type') ?? '').includes('json');
    },

    async parse(res: Response, finalUrl: string): Promise<PaymentRequest> {
      const body: unknown = res.headers.has(PAYMENT_REQUIRED)
        ? undefined
        : await res
            .clone()
            .json()
            .catch(() => undefined);
      let decoded: unknown;
      try {
        decoded = http.getPaymentRequiredResponse((name) => res.headers.get(name), body);
      } catch (cause) {
        throw new PennyError('INVALID_REQUEST', 'Unreadable x402 payment requirements', { cause });
      }
      const required = paymentRequiredSchema.safeParse(decoded);
      if (!required.success)
        throw new PennyError('INVALID_REQUEST', 'Malformed x402 payment requirements');

      const options = required.data.accepts.flatMap((o) => {
        const parsed = optionSchema.safeParse(o);
        return parsed.success ? [parsed.data] : [];
      });
      const asset = (o: X402Option) => assets.find((a) => a.contract === o.asset);
      const chosen = options.find((o) => o.scheme === 'exact' && o.network === network && asset(o));
      if (!chosen) {
        const offered =
          options.map((o) => `${o.scheme} ${o.network} ${o.asset}`).join('; ') || 'nothing';
        throw new PennyError('NO_COMPATIBLE_OPTION', `No payable x402 option. Offered: ${offered}`);
      }

      const amountStr = chosen.amount ?? chosen.maxAmountRequired;
      if (amountStr === undefined)
        throw new PennyError('INVALID_REQUEST', 'x402 option has no amount');
      const { origin, resourceUrl, displayDomain } = originParts(finalUrl);
      const description = required.data.resource?.description ?? required.data.description;
      const raw: X402Raw = { paymentRequired: decoded, accepted: chosen };

      const request: PaymentRequest = {
        id: opts.newId(),
        protocol: 'x402',
        network,
        resourceUrl,
        origin,
        displayDomain,
        // Safe: `asset(chosen)` was checked when the option was selected.
        asset: asset(chosen) ?? TESTNET_USDC,
        amount: parseAmount(amountStr),
        payTo: chosen.payTo,
        raw,
        createdAt: opts.now(),
      };
      if (description !== undefined && description !== '') request.description = description;
      if (chosen.maxTimeoutSeconds !== undefined) request.timeoutSeconds = chosen.maxTimeoutSeconds;
      return request;
    },

    buildRetry(_req: PaymentRequest, signed: SignedPayment, init: RequestInit): RequestInit {
      const headers = new Headers(init.headers);
      for (const [name, value] of Object.entries(signed.retryHeaders)) headers.set(name, value);
      return { ...init, headers };
    },

    parseReceipt(res: Response): Partial<Receipt> {
      const header = res.headers.get(PAYMENT_RESPONSE) ?? res.headers.get(`X-${PAYMENT_RESPONSE}`);
      if (header !== null) {
        let settle: z.infer<typeof settleSchema>;
        try {
          settle = settleSchema.parse(
            http.getPaymentSettleResponse((name) => res.headers.get(name)),
          );
        } catch {
          return { status: 'unknown' };
        }
        if (!settle.success) {
          const failureReason = REFUSALS.get(settle.errorReason) ?? 'SETTLEMENT_FAILED';
          return { status: 'failed', failureReason };
        }
        const out: Partial<Receipt> = { status: res.ok ? 'settled' : 'paid_not_delivered' };
        if (settle.transaction !== undefined) out.txHash = settle.transaction;
        return out;
      }
      // A second 402 means the merchant refused the payment; nothing was settled.
      if (res.status === 402)
        return { status: 'failed', failureReason: refusal(res) ?? 'MERCHANT_REJECTED' };
      // No settlement proof either way: reconcile later rather than guess (FLOW.md §4.2).
      return { status: 'unknown' };
    },
  };
}
