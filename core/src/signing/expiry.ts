/**
 * Signature expiry: min(merchant timeout, 120 s), turned into a ledger number from recent close times (D10).
 * Ledgers got faster in Protocol 28 and their pace varies, so a fixed ledger count is never used.
 *
 * Roadmap: R3.11 · Design: Decision.md D10
 */
import { PennyError } from '../errors.js';
import { DEFAULTS } from '../types.js';

export const MAX_SIGNATURE_SECONDS = DEFAULTS.maxSignatureSeconds;

export interface LedgerClose {
  sequence: number;
  /** Unix seconds. */
  closeTime: number;
}

/** Reads recent ledger closes, oldest first, ending at the latest ledger. */
export interface LedgerClock {
  recentCloses(): Promise<LedgerClose[]>;
}

/**
 * The last ledger at which the signature may still be valid. Pure: takes the closes as input.
 * Uses the SLOWEST recent close interval, so the window never runs longer than `seconds` if ledgers
 * slow down a little; if they speed up the window gets shorter, which is the safe side.
 */
export function expiryLedger(closes: readonly LedgerClose[], timeoutSeconds?: number): number {
  const seconds = Math.min(timeoutSeconds ?? MAX_SIGNATURE_SECONDS, MAX_SIGNATURE_SECONDS);
  if (!(seconds > 0)) throw new PennyError('EXPIRED', 'The merchant gave no time to pay');
  const sorted = [...closes].sort((a, b) => a.sequence - b.sequence);
  const latest = sorted.at(-1);
  if (latest === undefined || sorted.length < 2) {
    throw new PennyError('NETWORK_ERROR', 'Not enough recent ledgers to compute signature expiry');
  }
  let slowest = 0;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    if (a === undefined || b === undefined) continue;
    const gap = b.sequence - a.sequence;
    if (gap <= 0) continue;
    slowest = Math.max(slowest, (b.closeTime - a.closeTime) / gap);
  }
  if (!(slowest > 0)) {
    throw new PennyError('NETWORK_ERROR', 'Recent ledger close times are not increasing');
  }
  return latest.sequence + Math.max(1, Math.floor(seconds / slowest));
}

/** Minimal slice of the SDK's rpc.Server this needs, so tests can fake it. */
export interface LedgerRpc {
  getLatestLedger(): Promise<{ sequence: number }>;
  getLedgers(req: {
    startLedger: number;
    pagination: { limit: number };
  }): Promise<{ ledgers: Array<{ sequence: number; ledgerCloseTime: string }> }>;
}

/** Reads the last `count` ledgers through RPC (one extra read before signing, D10's trade-off). */
export function rpcLedgerClock(rpc: LedgerRpc, count = 10): LedgerClock {
  return {
    async recentCloses() {
      const { sequence } = await rpc.getLatestLedger();
      const { ledgers } = await rpc.getLedgers({
        startLedger: Math.max(1, sequence - count + 1),
        pagination: { limit: count },
      });
      return ledgers.map((l) => ({ sequence: l.sequence, closeTime: Number(l.ledgerCloseTime) }));
    },
  };
}
