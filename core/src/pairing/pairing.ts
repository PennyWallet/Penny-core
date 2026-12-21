/**
 * Pairing: 6-char code from the device public key, approve URL (fragment), on-chain verification of the callback.
 *
 * Roadmap: R3.16 · Req: L2 · Design: ARCHITECTURE.md §6.7, FLOW.md §3.2
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { Surface } from '../types.js';
import { notImplemented } from '../errors.js';

export interface PairingRequest {
  publicKey: string;
  label: string;
  surface: Surface;
  capUsdc: string; // AmountStr of the requested daily cap
}

export interface PairingCallback {
  contractId: string;
  ruleId: number;
}

export function pairingCode(_publicKey: string): Promise<string> {
  return notImplemented('R3.16');
}

export function approveUrl(_pwaOrigin: string, _req: PairingRequest): string {
  return notImplemented('R3.16');
}

/** Never trust the callback alone: the rule must exist on-chain with this key. */
export async function verifyPairing(_cb: PairingCallback, _publicKey: string): Promise<boolean> {
  return notImplemented('R3.16');
}
