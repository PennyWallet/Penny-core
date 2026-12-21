/**
 * detect() across adapters; NO_COMPATIBLE_OPTION / UNSUPPORTED_PROTOCOL.
 *
 * Roadmap: R3.05 · Req: PAY1
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { ProtocolAdapter } from './types.js';
import { notImplemented } from '../errors.js';

export function detectProtocol(
  _res: Response,
  _adapters: readonly ProtocolAdapter[],
): ProtocolAdapter {
  return notImplemented('R3.05');
}
