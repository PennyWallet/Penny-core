/**
 * Expiry: min(timeout, 120 s) in ledgers from recent close times, using the slowest recent pace (D10).
 *
 * Roadmap: R3.11
 */
import { describe, expect, it } from 'vitest';
import { expiryLedger, MAX_SIGNATURE_SECONDS, rpcLedgerClock, type LedgerClose } from './expiry.js';

/** `count` ledgers ending at `latest`, each `interval` seconds apart. */
function closes(latest: number, interval: number, count = 10): LedgerClose[] {
  return Array.from({ length: count }, (_, i) => ({
    sequence: latest - count + 1 + i,
    closeTime: 1_800_000_000 + i * interval,
  }));
}

describe('signature expiry', () => {
  it('caps at 120 s: 5 s ledgers → 24 ledgers ahead', () => {
    expect(MAX_SIGNATURE_SECONDS).toBe(120);
    expect(expiryLedger(closes(1000, 5))).toBe(1024);
    expect(expiryLedger(closes(1000, 5), 600)).toBe(1024);
  });

  it('uses the merchant timeout when shorter', () => {
    expect(expiryLedger(closes(1000, 5), 60)).toBe(1012);
    expect(expiryLedger(closes(1000, 5), 120)).toBe(1024);
    expect(expiryLedger(closes(1000, 5), 121)).toBe(1024);
  });

  it('follows faster ledgers (Protocol 28) instead of a fixed count', () => {
    expect(expiryLedger(closes(1000, 2.5))).toBe(1048);
  });

  it('uses the slowest recent interval so real time never exceeds the window', () => {
    const c = closes(1000, 4);
    const last = c.at(-1);
    if (last) last.closeTime += 2; // one 6 s ledger
    expect(expiryLedger(c)).toBe(1000 + Math.floor(120 / 6));
  });

  it('handles gaps in the sequence and unsorted input', () => {
    const c = [
      { sequence: 1000, closeTime: 100 },
      { sequence: 990, closeTime: 50 },
    ];
    expect(expiryLedger(c)).toBe(1024);
  });

  it('is at least one ledger ahead', () => {
    expect(expiryLedger(closes(1000, 5), 1)).toBe(1001);
  });

  it('rejects a zero or negative timeout as expired', () => {
    expect(() => expiryLedger(closes(1000, 5), 0)).toThrow(
      expect.objectContaining({ code: 'EXPIRED' }) as Error,
    );
  });

  it('refuses to guess without enough increasing closes', () => {
    expect(() => expiryLedger([{ sequence: 1, closeTime: 1 }])).toThrow(
      expect.objectContaining({ code: 'NETWORK_ERROR' }) as Error,
    );
    expect(() =>
      expiryLedger([
        { sequence: 1, closeTime: 5 },
        { sequence: 2, closeTime: 5 },
      ]),
    ).toThrow(expect.objectContaining({ code: 'NETWORK_ERROR' }) as Error);
  });

  it('rpcLedgerClock reads the last ledgers ending at the latest', async () => {
    const calls: unknown[] = [];
    const clock = rpcLedgerClock(
      {
        getLatestLedger: () => Promise.resolve({ sequence: 500 }),
        getLedgers: (req) => {
          calls.push(req);
          return Promise.resolve({
            ledgers: closes(500, 5, 10).map((l) => ({
              sequence: l.sequence,
              ledgerCloseTime: String(l.closeTime),
            })),
          });
        },
      },
      10,
    );
    const got = await clock.recentCloses();
    expect(calls).toEqual([{ startLedger: 491, pagination: { limit: 10 } }]);
    expect(expiryLedger(got)).toBe(524);
  });
});
