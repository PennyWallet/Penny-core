/**
 * One payment in flight per device; queued amounts are reserved against balance and cap.
 *
 * Roadmap: R3.10 · Req: PAY7 · Design: Decision.md D14
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { Amount, PaymentRequest } from '../types.js';
import { notImplemented } from '../errors.js';

export interface PaymentQueue {
  enqueue<T>(deviceId: string, req: PaymentRequest, run: () => Promise<T>): Promise<T>;
  reserved(deviceId: string): Amount;
}

export function createPaymentQueue(): PaymentQueue {
  return notImplemented('R3.10');
}
