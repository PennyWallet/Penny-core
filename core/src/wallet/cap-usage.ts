/**
 * Cap usage of a device rule. The chain is the source of truth: the OZ spending-limit policy exposes its
 * rolling history (spike V2). If that read fails, usage is estimated from local receipts and flagged
 * `estimated: true` (B9); the chain still enforces the real cap either way.
 *
 * Roadmap: R3.15 · Req: L3 · Design: ARCHITECTURE.md §6.3, B9; docs/spike-notes.md V2
 */
import type { Amount, CapUsage, DeviceKey, EpochMs, Receipt, ReceiptStatus } from '../types.js';

/** Mirrors the policy's `SpendingLimitData` (smart-account-kit `contract-types.d.ts`). */
export interface SpendingLimitData {
  spending_limit: bigint;
  period_ledgers: number;
  spending_history: ReadonlyArray<{ amount: bigint; ledger_sequence: number }>;
  cached_total_spent: bigint;
}

const max0 = (a: Amount): Amount => (a > 0n ? a : 0n);

/**
 * Usage from the policy state at `currentLedger`. Rolling window: an entry still counts while
 * `ledger_sequence + period_ledgers >= currentLedger`. Counting the boundary entry is the cautious side:
 * at worst Penny shows a little less room than the chain allows, never more.
 */
export function capUsageFromPolicy(input: {
  device: DeviceKey;
  data: SpendingLimitData;
  currentLedger: number;
  now: EpochMs;
  /** Recent seconds per ledger, to estimate when room frees up. Omit to leave `resetsAt` unset. */
  secondsPerLedger?: number;
}): CapUsage {
  const { data, currentLedger } = input;
  const live = data.spending_history.filter(
    (e) => e.ledger_sequence + data.period_ledgers >= currentLedger,
  );
  const spent = live.reduce((sum, e) => sum + e.amount, 0n);
  const usage: CapUsage = {
    deviceId: input.device.id,
    spent,
    remaining: max0(data.spending_limit - spent),
    estimated: false,
    fetchedAt: input.now,
  };
  const oldest = live.reduce<number | undefined>(
    (min, e) => (min === undefined || e.ledger_sequence < min ? e.ledger_sequence : min),
    undefined,
  );
  if (oldest !== undefined && input.secondsPerLedger !== undefined && input.secondsPerLedger > 0) {
    const ledgersLeft = oldest + data.period_ledgers + 1 - currentLedger;
    usage.resetsAt = input.now + Math.ceil(ledgersLeft * input.secondsPerLedger) * 1000;
  }
  return usage;
}

/** Receipts that may have moved money: settled ones, and any that were signed and might have landed. */
const MAY_HAVE_SPENT: ReadonlySet<ReceiptStatus> = new Set([
  'settled',
  'paid_not_delivered',
  'submitted',
  'unknown',
]);

/**
 * Fallback when the chain can't be read: this surface's own receipts in the last period. Only this
 * surface's payments are known, so the UI must label the result "estimated".
 */
export function estimateCapUsage(
  device: DeviceKey,
  receipts: readonly Receipt[],
  now: EpochMs,
): CapUsage {
  const since = now - device.periodSeconds * 1000;
  const spent = receipts
    .filter((r) => r.deviceId === device.id && r.createdAt > since && MAY_HAVE_SPENT.has(r.status))
    .reduce((sum, r) => sum + r.amount, 0n);
  return {
    deviceId: device.id,
    spent,
    remaining: max0(device.capPerPeriod - spent),
    estimated: true,
    fetchedAt: now,
  };
}
