/**
 * Builds the MPP charge credential (D38). The signed transfer is the same one x402 carries, so the official
 * Stellar client builds and simulates it and the device key signs it once; `mppx` then writes the credential.
 * `@stellar/mpp` 0.7.1's own client can't be used: it fails on our SDK version (docs/spike-notes.md, R8.07).
 *
 * Roadmap: R3.06 · Req: PAY1, PAY6 · Design: ARCHITECTURE.md §6.2, Decision.md D38
 */
import { Credential } from 'mppx';
import { z } from 'zod';
import { PennyError } from '../errors.js';
import { serializeAmount } from '../money/amount.js';
import { MAX_SIGNATURE_SECONDS } from '../signing/expiry.js';
import type { MppRaw } from './mpp.js';
import { walletScheme, type WalletPayer } from './wallet-signer.js';
import type { PaymentBuilder } from './x402-payment.js';

const payloadSchema = z.object({ transaction: z.string().min(1) });

export function createMppPaymentBuilder(opts: WalletPayer & { now: () => number }): PaymentBuilder {
  return async (req, session) => {
    if (req.protocol !== 'mpp') throw new PennyError('UNSUPPORTED_PROTOCOL', 'Not an MPP request');
    // The approval may have taken longer than the offer lasts: don't sign what the server will refuse.
    if (req.expiresAt !== undefined && req.expiresAt <= opts.now())
      throw new PennyError('EXPIRED', 'The offer expired before it was signed');

    const { scheme, signedEntries } = walletScheme(opts, session);
    // Amount, payee and asset come from the validated request the user approved, not from the raw challenge.
    const { payload } = await scheme.createPaymentPayload(2, {
      scheme: 'exact',
      network: req.network,
      asset: req.asset.contract,
      amount: serializeAmount(req.amount),
      payTo: req.payTo,
      maxTimeoutSeconds: Math.min(
        req.timeoutSeconds ?? MAX_SIGNATURE_SECONDS,
        MAX_SIGNATURE_SECONDS,
      ),
      extra: { areFeesSponsored: true },
    });
    if (signedEntries.length === 0)
      throw new PennyError('SIGNING_FAILED', 'The payment carried no auth entry to sign');

    const { transaction } = payloadSchema.parse(payload);
    const credential = Credential.from({
      challenge: (req.raw as MppRaw).challenge,
      payload: { type: 'transaction', transaction },
      source: `did:pkh:${req.network}:${opts.walletContractId}`,
    });
    return {
      retryHeaders: { Authorization: Credential.serialize(credential) },
      authEntriesXdr: signedEntries,
    };
  };
}
