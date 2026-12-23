/**
 * decide(): one test per rule, boundaries at == and +1, and rule precedence.
 *
 * Roadmap: R3.08
 */
import { describe, expect, it } from 'vitest';
import type { Asset, DecisionContext, DeviceKey, PaymentRequest, SiteRule } from '../types.js';
import { decide } from './decide.js';

const NOW = 1_800_000_000_000;
const USDC: Asset = { code: 'USDC', issuer: 'GISSUER', contract: 'CUSDC', decimals: 7 };

const device: DeviceKey = {
  id: 'dev-web',
  walletId: 'CWALLET',
  contextRuleId: 1,
  publicKey: 'GDEVICE',
  surface: 'web',
  label: 'Web',
  capPerPeriod: 50_000_000n,
  periodSeconds: 86_400,
  siteBudgetPerDay: 10_000_000n,
  revoked: false,
  createdAt: 0,
};

const trustedSite: SiteRule = {
  origin: 'https://shop.test',
  trusted: true,
  rejectCount: 0,
  updatedAt: 0,
};

function req(over: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    id: 'r1',
    protocol: 'x402',
    network: 'stellar:testnet',
    resourceUrl: 'https://shop.test/article',
    origin: 'https://shop.test',
    displayDomain: 'shop.test',
    asset: USDC,
    amount: 500_000n,
    payTo: 'GMERCHANT',
    raw: null,
    createdAt: NOW,
    ...over,
  };
}

function ctx(over: Partial<DecisionContext> = {}): DecisionContext {
  return {
    now: NOW,
    network: 'stellar:testnet',
    supportedAssets: [USDC],
    device,
    balance: 100_000_000n,
    capRemaining: 50_000_000n,
    reserved: 0n,
    site: trustedSite,
    siteSpentToday: 0n,
    siteDailyBudget: 10_000_000n,
    autoPayLimit: 1_000_000n,
    rateLimitMs: 10_000,
    ...over,
  };
}

describe('decide(): one test per rule, first match wins', () => {
  it('1 denies wrong_network', () => {
    expect(decide(req({ network: 'stellar:pubnet' }), ctx())).toEqual({
      kind: 'deny',
      reason: 'wrong_network',
    });
  });

  it('2 denies unsupported_asset, matched by SAC contract ID, not by code', () => {
    const fake: Asset = { ...USDC, contract: 'CFAKEUSDC' };
    expect(decide(req({ asset: fake }), ctx())).toEqual({
      kind: 'deny',
      reason: 'unsupported_asset',
    });
    const sameContractOtherCode: Asset = { ...USDC, code: 'XYZ' };
    expect(decide(req({ asset: sameContractOtherCode }), ctx()).kind).toBe('auto');
  });

  it('3 denies expired only once expiresAt is in the past', () => {
    expect(decide(req({ expiresAt: NOW - 1 }), ctx())).toEqual({ kind: 'deny', reason: 'expired' });
    expect(decide(req({ expiresAt: NOW }), ctx()).kind).toBe('auto');
    expect(decide(req(), ctx()).kind).toBe('auto'); // no expiry at all
  });

  it('4 denies device_revoked', () => {
    expect(decide(req(), ctx({ device: { ...device, revoked: true } }))).toEqual({
      kind: 'deny',
      reason: 'device_revoked',
    });
  });

  it('5 denies insufficient_funds when amount > balance - reserved (== passes, +1 fails)', () => {
    const c = ctx({ balance: 1_000_000n, reserved: 500_000n });
    expect(decide(req({ amount: 500_000n }), c).kind).toBe('auto');
    expect(decide(req({ amount: 500_001n }), c)).toEqual({
      kind: 'deny',
      reason: 'insufficient_funds',
    });
  });

  it('6 denies over_cap when amount > capRemaining - reserved (== passes, +1 fails)', () => {
    const c = ctx({ capRemaining: 800_000n, reserved: 300_000n });
    expect(decide(req({ amount: 500_000n }), c).kind).toBe('auto');
    expect(decide(req({ amount: 500_001n }), c)).toEqual({ kind: 'deny', reason: 'over_cap' });
  });

  it('7 denies site_budget_exceeded (== passes, +1 fails)', () => {
    const c = ctx({ siteSpentToday: 9_500_000n });
    expect(decide(req({ amount: 500_000n }), c).kind).toBe('auto');
    expect(decide(req({ amount: 500_001n }), c)).toEqual({
      kind: 'deny',
      reason: 'site_budget_exceeded',
    });
  });

  it('8 denies site_muted while mutedUntil > now', () => {
    expect(decide(req(), ctx({ site: { ...trustedSite, mutedUntil: NOW + 1 } }))).toEqual({
      kind: 'deny',
      reason: 'site_muted',
    });
    expect(decide(req(), ctx({ site: { ...trustedSite, mutedUntil: NOW } })).kind).toBe('auto');
  });

  it('9 asks untrusted_site for unknown, untrusted and lapsed sites', () => {
    const ask = { kind: 'ask', reason: 'untrusted_site' };
    expect(decide(req(), ctx({ site: undefined }))).toEqual(ask);
    expect(decide(req(), ctx({ site: { ...trustedSite, trusted: false } }))).toEqual(ask);
    expect(decide(req(), ctx({ site: { ...trustedSite, trustedUntil: NOW - 1 } }))).toEqual(ask);
    expect(decide(req(), ctx({ site: { ...trustedSite, trustedUntil: NOW } })).kind).toBe('auto');
  });

  it('10 asks over_autopay above the auto-pay limit (== auto, +1 asks)', () => {
    expect(decide(req({ amount: 1_000_000n }), ctx()).kind).toBe('auto');
    expect(decide(req({ amount: 1_000_001n }), ctx())).toEqual({
      kind: 'ask',
      reason: 'over_autopay',
    });
  });

  it('11 asks rate_limited within 10 s of the last auto-payment', () => {
    const at = (ms: number) => ctx({ site: { ...trustedSite, lastAutoPayAt: NOW - ms } });
    expect(decide(req(), at(9_999))).toEqual({ kind: 'ask', reason: 'rate_limited' });
    expect(decide(req(), at(10_000)).kind).toBe('auto');
  });

  it('12 returns auto otherwise', () => {
    expect(decide(req(), ctx())).toEqual({ kind: 'auto' });
  });

  it('earlier rules win over later ones', () => {
    const everythingWrong = ctx({
      device: { ...device, revoked: true },
      balance: 0n,
      site: { ...trustedSite, trusted: false, mutedUntil: NOW + 1 },
    });
    expect(decide(req({ network: 'stellar:pubnet' }), everythingWrong)).toEqual({
      kind: 'deny',
      reason: 'wrong_network',
    });
    expect(decide(req(), everythingWrong)).toEqual({ kind: 'deny', reason: 'device_revoked' });
    // A deny always beats an ask: an untrusted site over the cap is refused, not offered.
    expect(decide(req(), ctx({ capRemaining: 0n, site: undefined }))).toEqual({
      kind: 'deny',
      reason: 'over_cap',
    });
    // Muted beats untrusted: no popup for a muted site.
    expect(
      decide(req(), ctx({ site: { ...trustedSite, trusted: false, mutedUntil: NOW + 1 } })),
    ).toEqual({
      kind: 'deny',
      reason: 'site_muted',
    });
  });

  it('is pure: same input, same output, inputs untouched', () => {
    const r = req();
    const c = ctx();
    const before = JSON.stringify({ r, c }, (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    expect(decide(r, c)).toEqual(decide(r, c));
    expect(
      JSON.stringify({ r, c }, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    ).toBe(before);
  });
});
