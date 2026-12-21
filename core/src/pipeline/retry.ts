/**
 * Retries resend the SAME stored signed payload, byte for byte; nothing here can sign (D15, CH7).
 * A receipt without a stored payload cannot be retried: it must go through approval again.
 *
 * Roadmap: R3.13 · Req: PAY6, PAY9 · Design: Decision.md D15
 */
import { PennyError } from '../errors.js';
import type { ProtocolAdapter } from '../protocols/types.js';
import type { PaymentRequest, Receipt } from '../types.js';

export function retryInit(
  adapter: ProtocolAdapter,
  req: PaymentRequest,
  receipt: Receipt,
  init: RequestInit = {},
): RequestInit {
  if (receipt.signed === undefined) {
    throw new PennyError('SIGNING_FAILED', 'No stored payment to resend; Penny never re-signs', {
      requestId: receipt.id,
    });
  }
  if (receipt.signed.requestId !== req.id || receipt.id !== req.id) {
    throw new PennyError('INVALID_REQUEST', 'Stored payment belongs to another request', {
      requestId: receipt.id,
    });
  }
  return adapter.buildRetry(req, receipt.signed, init);
}
