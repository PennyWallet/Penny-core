/**
 * Builds DecisionContext: balance + cap usage (15 s cache), reservations, site spent today, trust/mute.
 *
 * Roadmap: R3.09
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { DecisionContext, PaymentRequest } from '../types.js';
import { notImplemented } from '../errors.js';

export async function buildDecisionContext(_req: PaymentRequest): Promise<DecisionContext> {
  return notImplemented('R3.09');
}
