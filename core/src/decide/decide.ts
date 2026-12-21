/**
 * decide(req, ctx): PURE function, 12 rules in order, first match wins. Changing order/conditions needs the user's OK.
 *
 * Roadmap: R3.08 · Req: PAY3, PAY5, PAY11, L6, L7 · Design: ARCHITECTURE.md §6.3, FLOW.md §4.1
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { Decision, DecisionContext, PaymentRequest } from '../types.js';
import { notImplemented } from '../errors.js';

export function decide(_req: PaymentRequest, _ctx: DecisionContext): Decision {
  // 1 wrong_network · 2 unsupported_asset · 3 expired · 4 device_revoked
  // 5 insufficient_funds · 6 over_cap · 7 site_budget_exceeded · 8 site_muted
  // 9 ask untrusted_site · 10 ask over_autopay · 11 ask rate_limited · 12 auto
  return notImplemented('R3.08');
}
