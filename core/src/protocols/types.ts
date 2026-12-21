/**
 * ProtocolAdapter interface: each protocol only encodes/decodes; signing is shared.
 *
 * Roadmap: R3.05, R3.06 · Req: PAY1 · Design: ARCHITECTURE.md §6.2
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { PaymentRequest, Receipt, SignedPayment } from '../types.js';

export interface ProtocolAdapter {
  id: 'x402' | 'mpp';
  detect(res: Response): boolean;
  /** `finalUrl` is the URL after redirects (E9). */
  parse(res: Response, finalUrl: string): Promise<PaymentRequest>;
  buildRetry(req: PaymentRequest, signed: SignedPayment, init: RequestInit): RequestInit;
  parseReceipt(res: Response, req: PaymentRequest): Partial<Receipt>;
}
