/**
 * The signer both payment builders give the official Stellar client: it pays from the smart account (a
 * C-address) and answers the client's `authorizeEntry` hook through ONE signing session, so an entry is
 * only ever signed by the device key, once. Keeps the signed entries for the receipt.
 *
 * Roadmap: R3.13, R3.06 · Req: PAY6 · Design: ARCHITECTURE.md §6.2, §6.5; docs/spike-notes.md V1
 */
import { xdr } from '@stellar/stellar-sdk';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import { PennyError } from '../errors.js';
import type { SigningSession } from '../signing/signer.js';
import { limitLedgerTimesWait } from './ledger-times.js';

export interface WalletPayer {
  walletContractId: string;
  rpcUrl: string;
  /** Configured Horizon (T26): the library reads ledger times there; without it, it picks its own default. */
  horizonUrl: string;
}

/** The official client for one approved payment, and the entries it had signed. */
export function walletScheme(
  opts: WalletPayer,
  session: SigningSession,
): { scheme: ExactStellarScheme; signedEntries: string[] } {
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
  limitLedgerTimesWait(opts.horizonUrl);
  const scheme = new ExactStellarScheme(signer as never, {
    url: opts.rpcUrl,
    horizonUrl: opts.horizonUrl,
  });
  return { scheme, signedEntries };
}
