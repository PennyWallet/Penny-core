/**
 * Picks the adapter for a response. Not a 402 → NOT_402; a 402 no adapter understands → UNSUPPORTED_PROTOCOL.
 *
 * Roadmap: R3.05 · Req: PAY1
 */
import { PennyError } from '../errors.js';
import type { ProtocolAdapter } from './types.js';

export function detectProtocol(
  res: Response,
  adapters: readonly ProtocolAdapter[],
): ProtocolAdapter {
  if (res.status !== 402) throw new PennyError('NOT_402', `Expected 402, got ${res.status}`);
  const adapter = adapters.find((a) => a.detect(res));
  if (!adapter)
    throw new PennyError(
      'UNSUPPORTED_PROTOCOL',
      'This 402 uses a payment protocol Penny does not support',
    );
  return adapter;
}
