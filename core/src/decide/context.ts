/**
 * Builds the DecisionContext for decide(): balance and cap usage (cached 15 s by the WalletReader),
 * this device's reservations, the site's spending in the last 24 h, trust/mute state and settings.
 * All I/O lives here so decide() stays pure.
 *
 * Roadmap: R3.09 · Req: PAY3 · Design: ARCHITECTURE.md §6.3
 */
import type { PaymentQueue } from '../queue/payment-queue.js';
import type { Store } from '../storage/types.js';
import {
  DEFAULTS,
  type Amount,
  type Asset,
  type DecisionContext,
  type DeviceKey,
  type EpochMs,
  type Network,
  type PaymentRequest,
  type Receipt,
} from '../types.js';
import type { WalletReader } from '../wallet/wallet-service.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface ContextDeps {
  wallet: Pick<WalletReader, 'balance' | 'capUsage'>;
  queue: Pick<PaymentQueue, 'reserved'>;
  store: Pick<Store, 'receipts' | 'siteRules' | 'settings'>;
  now(): EpochMs;
  network: Network;
  supportedAssets: readonly Asset[];
  /** The smart account (C-address) that pays. */
  walletContractId: string;
}

/**
 * Spending on one origin in the last 24 h (rolling, like the on-chain cap). Every receipt that is not
 * `failed` counts, queued and in-flight ones included, so concurrent requests can't both slip under the
 * budget (E1).
 */
export function siteSpentInLastDay(
  receipts: readonly Receipt[],
  origin: string,
  now: EpochMs,
): Amount {
  return receipts
    .filter((r) => r.origin === origin && r.status !== 'failed' && r.createdAt > now - DAY_MS)
    .reduce((sum, r) => sum + r.amount, 0n);
}

export async function buildDecisionContext(
  deps: ContextDeps,
  req: PaymentRequest,
  device: DeviceKey,
): Promise<DecisionContext> {
  const [balance, cap, site, receipts, settings] = await Promise.all([
    deps.wallet.balance(deps.walletContractId),
    // What is left for this seller, when the device has a budget for each (D48).
    deps.wallet.capUsage(device, req.payTo),
    deps.store.siteRules.get(req.origin),
    deps.store.receipts.list({ origin: req.origin }),
    deps.store.settings.get(),
  ]);
  const now = deps.now();
  return {
    now,
    network: deps.network,
    supportedAssets: deps.supportedAssets,
    device,
    balance,
    capRemaining: cap.remaining,
    reserved: deps.queue.reserved(device.id),
    site,
    siteSpentToday: siteSpentInLastDay(receipts, req.origin, now),
    siteDailyBudget: device.siteBudgetPerDay,
    autoPayLimit: settings.autoPayLimit,
    rateLimitMs: DEFAULTS.rateLimitMs,
  };
}
