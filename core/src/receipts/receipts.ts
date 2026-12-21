/**
 * Receipt state machine (FLOW.md §4.2), persist before signing, reconcile on startup.
 *
 * Roadmap: R3.12 · Req: H1, H2 · Design: ARCHITECTURE.md §7.1
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { ReceiptStatus } from '../types.js';

/** Allowed transitions. Anything else is a bug. */
export const RECEIPT_TRANSITIONS: Readonly<Record<ReceiptStatus, readonly ReceiptStatus[]>> = {
  queued: ['signing', 'failed'],
  signing: ['submitted', 'failed'],
  submitted: ['settled', 'paid_not_delivered', 'failed', 'unknown'],
  unknown: ['settled', 'failed'],
  settled: [],
  paid_not_delivered: [],
  failed: [],
};

export const IN_FLIGHT_STATUSES: readonly ReceiptStatus[] = [
  'queued',
  'signing',
  'submitted',
  'unknown',
];

// TODO(R3.12): transition(), reconcileOnStartup()
