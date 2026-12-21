/**
 * decide(req, ctx): PURE function, 12 rules in order, first match wins (ARCHITECTURE.md §6.3).
 * Changing the order or a condition needs the user's OK (Constraints.md §3.1).
 * No I/O and no clock reads: the time comes from ctx.now.
 *
 * Roadmap: R3.08 · Req: PAY3, PAY5, PAY11, L6, L7 · Design: ARCHITECTURE.md §6.3, FLOW.md §4.1
 */

import type { Decision, DecisionContext, PaymentRequest } from '../types.js';

export function decide(req: PaymentRequest, ctx: DecisionContext): Decision {
  const { now, site } = ctx;

  // 1. A request for another network can never settle against this wallet.
  if (req.network !== ctx.network) return { kind: 'deny', reason: 'wrong_network' };

  // 2. Assets are matched by SAC contract ID only; a lookalike code proves nothing (D9).
  if (!ctx.supportedAssets.some((a) => a.contract === req.asset.contract)) {
    return { kind: 'deny', reason: 'unsupported_asset' };
  }

  // 3.
  if (req.expiresAt !== undefined && req.expiresAt < now)
    return { kind: 'deny', reason: 'expired' };

  // 4.
  if (ctx.device.revoked) return { kind: 'deny', reason: 'device_revoked' };

  // 5. Money already queued or in flight is not spendable (CH4, E2).
  if (req.amount > ctx.balance - ctx.reserved)
    return { kind: 'deny', reason: 'insufficient_funds' };

  // 6. Mirrors the on-chain cap so the user sees a clear refusal instead of a failed transaction (CH2).
  if (req.amount > ctx.capRemaining - ctx.reserved) return { kind: 'deny', reason: 'over_cap' };

  // 7.
  if (ctx.siteSpentToday + req.amount > ctx.siteDailyBudget) {
    return { kind: 'deny', reason: 'site_budget_exceeded' };
  }

  // 8.
  if (site?.mutedUntil !== undefined && site.mutedUntil > now)
    return { kind: 'deny', reason: 'site_muted' };

  // 9. Trust lapses: a site trusted with no end date stays trusted; one with an end date expires.
  const trusted =
    site?.trusted === true && !(site.trustedUntil !== undefined && site.trustedUntil < now);
  if (!trusted) return { kind: 'ask', reason: 'untrusted_site' };

  // 10.
  if (req.amount > ctx.autoPayLimit) return { kind: 'ask', reason: 'over_autopay' };

  // 11. Stops a page from draining the auto-pay allowance with rapid repeat requests (E1).
  if (site.lastAutoPayAt !== undefined && now - site.lastAutoPayAt < ctx.rateLimitMs) {
    return { kind: 'ask', reason: 'rate_limited' };
  }

  // 12.
  return { kind: 'auto' };
}
