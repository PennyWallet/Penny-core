/**
 * MPP charge (pull, sponsored) adapter. Wraps @stellar/mpp + mppx.
 *
 * Roadmap: R3.06 · Req: PAY1
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { ProtocolAdapter } from './types.js';
import { notImplemented } from '../errors.js';

export function createMppAdapter(): ProtocolAdapter {
  return notImplemented('R3.06');
}
