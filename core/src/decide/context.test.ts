/**
 * DecisionContext assembly with a fake chain reader, queue and store.
 *
 * Roadmap: R3.09
 */
import { describe, expect, it } from 'vitest';
import { TESTNET_USDC } from '../config/networks.js';
import { DEFAULT_SETTINGS } from '../storage/rows.js';
import type { PaymentRequest, Receipt, ReceiptStatus, SiteRule } from '../types.js';
import { DEVICE } from '../../test/devices.js';
import { buildDecisionContext, siteSpentInLastDay } from './context.js';
import { decide } from './decide.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ORIGIN = 'https://shop.test';
const req = { origin: ORIGIN, amount: 500_000n } as unknown as PaymentRequest;
const receipt = (status: ReceiptStatus, amount: bigint, createdAt: number, origin = ORIGIN) =>
  ({ status, amount, createdAt, origin }) as unknown as Receipt;

describe('siteSpentInLastDay', () => {
  it('counts every non-failed receipt for the origin in the last 24 h, in-flight included', () => {
    const receipts = [
      receipt('settled', 1n, NOW - 1),
      receipt('queued', 2n, NOW - 1),
      receipt('submitted', 4n, NOW - 1),
      receipt('paid_not_delivered', 8n, NOW - 1),
      receipt('failed', 16n, NOW - 1),
      receipt('settled', 32n, NOW - DAY),
      receipt('settled', 64n, NOW - DAY + 1),
      receipt('settled', 128n, NOW - 1, 'https://other.test'),
    ];
    expect(siteSpentInLastDay(receipts, ORIGIN, NOW)).toBe(1n + 2n + 4n + 8n + 64n);
  });
});

describe('buildDecisionContext', () => {
  const site: SiteRule = {
    origin: ORIGIN,
    trusted: true,
    trustedUntil: NOW + DAY,
    rejectCount: 0,
    updatedAt: 0,
  };
  const deps = (receipts: Receipt[] = []) => ({
    wallet: {
      balance: (id: string) => (expect(id).toBe('CWALLET'), Promise.resolve(20_000_000n)),
      // What is left is asked for the seller being paid (D48).
      capUsage: (_: unknown, payTo?: string) => (
        expect(payTo).toBe(req.payTo),
        Promise.resolve({
          deviceId: DEVICE.id,
          spent: 1n,
          remaining: 49_999_999n,
          estimated: false,
          fetchedAt: NOW,
        })
      ),
    },
    queue: { reserved: (id: string) => (id === DEVICE.id ? 300_000n : 0n) },
    store: {
      receipts: { list: () => Promise.resolve(receipts) },
      siteRules: { get: (o: string) => Promise.resolve(o === ORIGIN ? site : undefined) },
      settings: { get: () => Promise.resolve(DEFAULT_SETTINGS) },
    } as never,
    now: () => NOW,
    network: 'stellar:testnet' as const,
    supportedAssets: [TESTNET_USDC],
    walletContractId: 'CWALLET',
  });

  it('assembles balance, cap, reservations, site state and settings', async () => {
    const ctx = await buildDecisionContext(
      deps([receipt('settled', 700_000n, NOW - 1)]),
      req,
      DEVICE,
    );
    expect(ctx).toEqual({
      now: NOW,
      network: 'stellar:testnet',
      supportedAssets: [TESTNET_USDC],
      device: DEVICE,
      balance: 20_000_000n,
      capRemaining: 49_999_999n,
      reserved: 300_000n,
      site,
      siteSpentToday: 700_000n,
      siteDailyBudget: DEVICE.siteBudgetPerDay,
      autoPayLimit: DEFAULT_SETTINGS.autoPayLimit,
      rateLimitMs: 10_000,
    });
  });

  it('feeds decide(): queued spending on a site counts toward its budget (E1)', async () => {
    const full = [receipt('queued', 9_600_000n, NOW - 1)];
    const ctx = await buildDecisionContext(deps(full), req, DEVICE);
    expect(
      decide({ ...req, network: 'stellar:testnet', asset: TESTNET_USDC } as PaymentRequest, ctx),
    ).toEqual({
      kind: 'deny',
      reason: 'site_budget_exceeded',
    });
  });
});
