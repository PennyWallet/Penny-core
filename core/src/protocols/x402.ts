/**
 * x402 adapter. Wraps @x402/stellar; no hand-rolled encoding (Constraints.md §3.2).
 *
 * Roadmap: R3.05 · Req: PAY1
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { ProtocolAdapter } from './types.js';
import { notImplemented } from '../errors.js';

export function createX402Adapter(): ProtocolAdapter {
  return notImplemented('R3.05');
}
