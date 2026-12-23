/**
 * Receipt state machine (FLOW.md §4.2). Receipts are written before signing so a restarted extension
 * worker can recover them, and every in-flight receipt is reconciled on startup.
 *
 * Roadmap: R3.12 · Req: H1, H2 · Design: ARCHITECTURE.md §7.1, Decision.md D15
 */
import { PennyError, type PennyErrorCode } from '../errors.js';
import type { EpochMs, PaymentRequest, Receipt, ReceiptStatus, Surface } from '../types.js';

/** Allowed transitions. Anything else is a bug. */
export const RECEIPT_TRANSITIONS: Readonly<Record<ReceiptStatus, readonly ReceiptStatus[]>> = {
  queued: ['signing', 'failed'],
  signing: ['submitted', 'failed'],
  submitted: ['settled', 'paid_not_delivered', 'failed', 'unknown'],
  unknown: ['settled', 'failed'],
  settled: [],
  paid_not_delivered: [],
  failed: [],
};

export const IN_FLIGHT_STATUSES: readonly ReceiptStatus[] = [
  'queued',
  'signing',
  'submitted',
  'unknown',
];

const FINAL: ReadonlySet<ReceiptStatus> = new Set(['settled', 'paid_not_delivered', 'failed']);

export function isFinal(status: ReceiptStatus): boolean {
  return FINAL.has(status);
}

/** A new `queued` receipt. Stores the path only: query strings can carry tokens (E18). */
export function createReceipt(
  req: PaymentRequest,
  deviceId: string,
  surface: Surface,
  now: EpochMs,
): Receipt {
  return {
    id: req.id,
    status: 'queued',
    protocol: req.protocol,
    origin: req.origin,
    displayDomain: req.displayDomain,
    resourcePath: new URL(req.resourceUrl).pathname,
    asset: { code: req.asset.code, contract: req.asset.contract },
    amount: req.amount,
    payTo: req.payTo,
    deviceId,
    surface,
    createdAt: now,
  };
}

export interface TransitionPatch {
  txHash?: string;
  failureReason?: PennyErrorCode;
  signed?: Receipt['signed'];
}

/**
 * Returns the receipt in its new status. Throws on any transition not in RECEIPT_TRANSITIONS.
 * A final status drops the signed payload: it may only be reused for retries while in flight (D15).
 */
export function transition(
  receipt: Receipt,
  to: ReceiptStatus,
  now: EpochMs,
  patch: TransitionPatch = {},
): Receipt {
  if (!RECEIPT_TRANSITIONS[receipt.status].includes(to)) {
    throw new PennyError(
      'INVALID_REQUEST',
      `Illegal receipt transition ${receipt.status} → ${to}`,
      { requestId: receipt.id },
    );
  }
  const next: Receipt = { ...receipt, status: to };
  if (patch.signed !== undefined) next.signed = patch.signed;
  if (patch.txHash !== undefined) next.txHash = patch.txHash;
  if (patch.failureReason !== undefined) next.failureReason = patch.failureReason;
  if (to === 'settled' || to === 'paid_not_delivered') next.settledAt = now;
  if (isFinal(to)) delete next.signed;
  return next;
}

/** What the chain says about a payment that may have been sent. */
export type ChainOutcome =
  | { status: 'settled'; txHash: string }
  | { status: 'failed' }
  /** Not found yet, but its signature has not expired: it could still land. */
  | { status: 'pending' };

export interface ReconcileDeps {
  receipts: {
    inFlight(): Promise<Receipt[]>;
    put(receipt: Receipt): Promise<void>;
  };
  /** Looks the payment up on-chain (by tx hash, or by its auth entry once the signature expired). */
  lookup(receipt: Receipt): Promise<ChainOutcome>;
  now(): EpochMs;
}

/**
 * Settles every receipt left in flight by a crash or a closed worker. Never re-signs and never resends:
 * it only reads the chain (CH7). A lookup that fails leaves that receipt `unknown` for the next start and
 * doesn't stop the others.
 */
export async function reconcileOnStartup(deps: ReconcileDeps): Promise<Receipt[]> {
  const out: Receipt[] = [];
  for (const original of await deps.receipts.inFlight()) {
    const now = deps.now();
    let r = original;
    if (r.status === 'queued' || (r.status === 'signing' && r.signed === undefined)) {
      // Never signed, so no money can have moved.
      r = transition(r, 'failed', now, { failureReason: 'NETWORK_ERROR' });
    } else {
      // Signed: it may have reached the merchant. Only the chain can say.
      if (r.status === 'signing') r = transition(r, 'submitted', now);
      if (r.status === 'submitted') r = transition(r, 'unknown', now);
      const outcome = await deps.lookup(r).catch((): ChainOutcome => ({ status: 'pending' }));
      if (outcome.status === 'settled')
        r = transition(r, 'settled', now, { txHash: outcome.txHash });
      else if (outcome.status === 'failed') {
        r = transition(r, 'failed', now, { failureReason: 'SETTLEMENT_FAILED' });
      }
    }
    if (r !== original) await deps.receipts.put(r);
    out.push(r);
  }
  return out;
}
