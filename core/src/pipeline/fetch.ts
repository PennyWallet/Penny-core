/**
 * penny.fetch: 402 → parse → validate → decide → approve → queue → persist → sign once → retry → receipt.
 *
 * Roadmap: R3.13 · Req: PAY6, PAY8, PAY9 · Design: ARCHITECTURE.md §6.1, FLOW.md §3.3
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { Decision, PaymentRequest, Surface } from '../types.js';

export type ApprovalResult = { approved: true; trustSite: boolean } | { approved: false };

/** Surface-specific UI that asks the user (approval sheet, popup window, TTY). */
export interface Approver {
  ask(req: PaymentRequest, decision: Extract<Decision, { kind: 'ask' }>): Promise<ApprovalResult>;
}

export interface PennyFetchOptions {
  approver: Approver;
  surface: Surface;
  /** Extension page-load flow: refuse non-GET (CH8). */
  getOnly?: boolean;
}

// TODO(R3.13): export async function pennyFetch(...)
