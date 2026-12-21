/**
 * Device-key signing through smart-account-kit. Sign ONLY after approval, ONCE per request.
 *
 * Roadmap: R3.11 · Req: PAY6 · Design: ARCHITECTURE.md §6.5
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { PaymentRequest, SignedPayment } from '../types.js';

export interface Signer {
  signPayment(req: PaymentRequest, authEntryXdr: string): Promise<SignedPayment>;
}

// TODO(R3.11): createDeviceSigner(kit, keyStore, deviceId) with a sign-once guard.
