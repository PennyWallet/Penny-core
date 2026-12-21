/**
 * Reads spending-limit usage from chain; falls back to a local estimate (estimated: true).
 *
 * Roadmap: R3.15 · Req: L3 · Design: ARCHITECTURE.md B9
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { CapUsage, DeviceKey } from '../types.js';
import { notImplemented } from '../errors.js';

export async function readCapUsage(_device: DeviceKey): Promise<CapUsage> {
  return notImplemented('R3.15');
}
