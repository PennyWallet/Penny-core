/**
 * Builds the x402 payment with the official libraries (no hand-rolled encoding): `@x402/stellar`'s exact
 * client simulates the USDC transfer and asks for each auth entry through its `authorizeEntry` hook, which
 * our signing session answers with the device key (spike R2.05). Runs only inside an approved, queued
 * payment, through a session that refuses a second use.
 *
 * Roadmap: R3.13 · Req: PAY6 · Design: ARCHITECTURE.md §6.2, §6.5; docs/spike-notes.md V1
 */
import { xdr } from '@stellar/stellar-sdk';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { PennyError } from '../errors.js';
import type { SigningSession } from '../signing/signer.js';
import type { PaymentRequest } from '../types.js';
import type { X402Raw } from './x402.js';

export interface BuiltPayment {
  retryHeaders: Record<string, string>;
  authEntriesXdr: string[];
}

/** Protocol-specific: turns an approved request into the headers to resend. Faked in pipeline tests. */
export type PaymentBuilder = (
  req: PaymentRequest,
  session: SigningSession,
) => Promise<BuiltPayment>;

export function createX402PaymentBuilder(opts: {
  walletContractId: string;
  rpcUrl: string;
  /** Configured Horizon (T26): the library reads ledger times there; without it, it picks its own default. */
  horizonUrl: string;
}): PaymentBuilder {
  return async (req, session) => {
    if (req.protocol !== 'x402')
      throw new PennyError('UNSUPPORTED_PROTOCOL', 'Not an x402 request');
    const raw = req.raw as X402Raw;
    const signedEntries: string[] = [];

    const signer = {
      address: opts.walletContractId,
      signAuthEntry: () => {
        // A C-address payer is signed through authorizeEntry; this path must never run.
        throw new PennyError('SIGNING_FAILED', 'Unexpected G-account signing path');
      },
      authorizeEntry: async (
        entry: xdr.SorobanAuthorizationEntry,
        _s: unknown,
        validUntil: number,
      ) => {
        const signed = await session.authorizeEntry(entry.toXDR('base64'), validUntil);
        signedEntries.push(signed);
        return xdr.SorobanAuthorizationEntry.fromXDR(signed, 'base64');
      },
    };
    const client = new x402HTTPClient(
      new x402Client().register(
        req.network,
        new ExactStellarScheme(signer as never, { url: opts.rpcUrl, horizonUrl: opts.horizonUrl }),
      ),
    );
    // Only the option Penny validated and the user approved: the library may not pick another.
    const required = {
      ...(raw.paymentRequired as Record<string, unknown>),
      accepts: [raw.accepted],
    };
    const payload = await client.createPaymentPayload(required as never);
    if (signedEntries.length === 0) {
      throw new PennyError('SIGNING_FAILED', 'The payment carried no auth entry to sign');
    }
    return {
      retryHeaders: client.encodePaymentSignatureHeader(payload),
      authEntriesXdr: signedEntries,
    };
  };
}
