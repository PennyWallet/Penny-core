/**
 * Validate a parsed request: amount, payee, self-payment, asset by SAC ID, origin, displayDomain (punycode).
 *
 * Roadmap: R3.07 · Req: PAY2 · Design: ARCHITECTURE.md §6.2
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { PaymentRequest, WalletRecord } from '../types.js';
import { notImplemented } from '../errors.js';

export function validateRequest(_req: PaymentRequest, _wallet: WalletRecord): PaymentRequest {
  return notImplemented('R3.07');
}
