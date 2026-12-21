/**
 * Signature expiry: min(merchant timeout, 120 s) converted to a ledger from recent close times.
 *
 * Roadmap: R3.11 · Design: Decision.md D10
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

export const MAX_SIGNATURE_SECONDS = 120;

// TODO(R3.11): export async function expiryLedger(timeoutSeconds?: number): Promise<number>
