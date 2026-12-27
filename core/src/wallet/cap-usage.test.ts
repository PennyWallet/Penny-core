/**
 * Cap usage from the policy's rolling history, and the local estimate fallback (B9).
 *
 * Roadmap: R3.15
 */
import { describe, expect, it } from 'vitest';
import { DEVICE } from '../../test/devices.js';
import type { Receipt, ReceiptStatus } from '../types.js';
import {
  capUsageFromPolicy,
  capUsageFromSellers,
  estimateCapUsage,
  type SpendingLimitData,
} from './cap-usage.js';

const NOW = 1_800_000_000_000;

const data = (history: Array<[bigint, number]>, limit = 50_000_000n): SpendingLimitData => ({
  spending_limit: limit,
  period_ledgers: 17_280,
  spending_history: history.map(([amount, ledger_sequence]) => ({ amount, ledger_sequence })),
  cached_total_spent: history.reduce((s, [a]) => s + a, 0n),
});

describe('capUsageFromSellers', () => {
  const device = { ...DEVICE, capPerPeriod: 9_900_000n };
  const usage = (...sellers: Array<[limit: bigint, spent: bigint]>) =>
    capUsageFromSellers({
      device,
      sellers: sellers.map(([limit, spent]) => ({ limit, spent })),
      now: NOW,
    });

  it("adds up what is left of each seller's own budget", () => {
    expect(usage([3_300_000n, 500_000n])).toMatchObject({
      spent: 500_000n,
      remaining: 2_800_000n,
      estimated: false,
    });
    expect(usage([3_300_000n, 3_300_000n], [3_300_000n, 0n], [3_300_000n, 1n])).toMatchObject({
      spent: 3_300_001n,
      remaining: 6_599_999n,
    });
  });

  it("never counts one seller's overspending against another, or reports negative room", () => {
    expect(usage([1n, 5n], [10n, 0n]).remaining).toBe(10n);
    expect(usage([0n, 0n]).remaining).toBe(0n);
  });

  it('never shows more than the device may take in all (terminals paired before D48)', () => {
    expect(usage([9_900_000n, 900_000n], [9_900_000n, 0n]).remaining).toBe(9_000_000n);
  });
});

describe('capUsageFromPolicy', () => {
  it('sums the entries inside the rolling window', () => {
    const u = capUsageFromPolicy({
      device: DEVICE,
      data: data([
        [500_000n, 100_000],
        [1_000_000n, 110_000],
      ]),
      currentLedger: 115_000,
      now: NOW,
    });
    expect(u).toMatchObject({
      spent: 1_500_000n,
      remaining: 48_500_000n,
      estimated: false,
      fetchedAt: NOW,
    });
    expect(u.resetsAt).toBeUndefined();
  });

  it('drops entries older than the period; the boundary entry still counts (cautious side)', () => {
    const d = data([
      [1n, 100_000],
      [10n, 100_001],
    ]);
    // 100_000 + 17_280 == 117_280: still counted at that ledger, gone one ledger later.
    expect(
      capUsageFromPolicy({ device: DEVICE, data: d, currentLedger: 117_280, now: NOW }).spent,
    ).toBe(11n);
    expect(
      capUsageFromPolicy({ device: DEVICE, data: d, currentLedger: 117_281, now: NOW }).spent,
    ).toBe(10n);
  });

  it('ignores a stale cached_total_spent and never reports negative room', () => {
    const d = { ...data([[60_000_000n, 100_000]]), cached_total_spent: 0n };
    expect(
      capUsageFromPolicy({ device: DEVICE, data: d, currentLedger: 100_001, now: NOW }).remaining,
    ).toBe(0n);
  });

  it('estimates when room frees up from the oldest live entry', () => {
    const u = capUsageFromPolicy({
      device: DEVICE,
      data: data([[1n, 100_000]]),
      currentLedger: 117_000,
      now: NOW,
      secondsPerLedger: 5,
    });
    expect(u.resetsAt).toBe(NOW + 281 * 5 * 1000);
  });
});

describe('estimateCapUsage (B9 fallback)', () => {
  const r = (
    id: string,
    status: ReceiptStatus,
    amount: bigint,
    createdAt: number,
    deviceId = 'dev-ext',
  ) => ({ id, status, amount, createdAt, deviceId }) as unknown as Receipt;

  it('counts this device’s receipts that may have moved money in the last period, flagged estimated', () => {
    const day = 86_400_000;
    const u = estimateCapUsage(
      DEVICE,
      [
        r('settled', 'settled', 1n, NOW - 1000),
        r('pnd', 'paid_not_delivered', 2n, NOW - 1000),
        r('sub', 'submitted', 4n, NOW - 1000),
        r('unk', 'unknown', 8n, NOW - 1000),
        r('failed', 'failed', 16n, NOW - 1000),
        r('queued', 'queued', 32n, NOW - 1000),
        r('old', 'settled', 64n, NOW - day),
        r('other', 'settled', 128n, NOW - 1000, 'dev-web'),
      ],
      NOW,
    );
    expect(u).toMatchObject({ spent: 15n, remaining: 50_000_000n - 15n, estimated: true });
  });
});
