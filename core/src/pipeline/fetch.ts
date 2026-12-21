/**
 * penny.fetch: 402 → detect → parse (final URL) → validate → decide → approve → queue (reserve, re-check)
 * → persist receipt → sign ONCE → persist signed payload → send → receipt.
 * Never signs before approval or for a denied request, never re-signs on retry, and a changed price is
 * asked again, never paid silently (FLOW.md §3.3, D15).
 *
 * Roadmap: R3.13 · Req: PAY3, PAY6, PAY8, PAY9 · Design: ARCHITECTURE.md §6.1, FLOW.md §3.3
 */
import { buildDecisionContext, type ContextDeps } from '../decide/context.js';
import { decide } from '../decide/decide.js';
import { PennyError, type PennyErrorCode } from '../errors.js';
import type { Logger } from '../platform.js';
import type { PaymentBuilder } from '../protocols/x402-payment.js';
import { detectProtocol } from '../protocols/registry.js';
import type { ProtocolAdapter } from '../protocols/types.js';
import { validateRequest } from '../protocols/validate.js';
import type { PaymentQueue } from '../queue/payment-queue.js';
import { createReceipt, transition } from '../receipts/receipts.js';
import { expiryLedger, type LedgerClock } from '../signing/expiry.js';
import type { DeviceSigner } from '../signing/signer.js';
import type { Store } from '../storage/types.js';
import type {
  Decision,
  DenyReason,
  DeviceKey,
  PaymentRequest,
  Receipt,
  SignedPayment,
  Surface,
  WalletRecord,
} from '../types.js';
import type { WalletReader } from '../wallet/wallet-service.js';
import { retryInit } from './retry.js';
import { withAutoPay, withRejection, withTrust } from './site-rules.js';

export type ApprovalResult = { approved: true; trustSite: boolean } | { approved: false };

/** Surface-specific UI that asks the user (approval sheet, popup window, TTY). */
export interface Approver {
  ask(req: PaymentRequest, decision: Extract<Decision, { kind: 'ask' }>): Promise<ApprovalResult>;
}

export interface PennyFetchOptions {
  approver: Approver;
  surface: Surface;
  /** Extension page-load flow: refuse non-GET (CH8). */
  getOnly?: boolean;
}

export interface PipelineDeps {
  fetch: typeof fetch;
  adapters: readonly ProtocolAdapter[];
  /** Builds and signs the payment for one protocol (x402: createX402PaymentBuilder). */
  builders: Partial<Record<ProtocolAdapter['id'], PaymentBuilder>>;
  wallet: WalletRecord;
  walletReader: Pick<WalletReader, 'balance' | 'capUsage' | 'invalidate'>;
  /** This surface's device key mirror. */
  device(): Promise<DeviceKey>;
  queue: PaymentQueue;
  store: Store;
  signer: DeviceSigner;
  clock: LedgerClock;
  context: Omit<ContextDeps, 'wallet' | 'queue' | 'store' | 'now' | 'walletContractId'>;
  now(): number;
  logger?: Logger;
}

const DENY_CODES: Record<DenyReason, PennyErrorCode> = {
  wrong_network: 'WRONG_NETWORK',
  unsupported_asset: 'UNSUPPORTED_ASSET',
  expired: 'EXPIRED',
  device_revoked: 'DEVICE_REVOKED',
  insufficient_funds: 'INSUFFICIENT_FUNDS',
  over_cap: 'OVER_CAP',
  site_budget_exceeded: 'SITE_BUDGET_EXCEEDED',
  site_muted: 'SITE_MUTED',
};

export async function pennyFetch(
  deps: PipelineDeps,
  url: string,
  init: RequestInit | undefined,
  opts: PennyFetchOptions,
): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const first = await deps.fetch(url, { ...init, redirect: 'follow' });
  if (first.status !== 402) return first;
  if (opts.getOnly === true && method !== 'GET') {
    throw new PennyError(
      'UNSUPPORTED_METHOD',
      `Penny pays ${method} requests only from the PWA or CLI`,
    );
  }
  // E9: the URL after redirects decides origin, site rules and where the paid retry goes.
  const finalUrl = first.url !== '' ? first.url : url;
  return payFor(deps, first, finalUrl, init ?? {}, opts, false);
}

async function payFor(
  deps: PipelineDeps,
  res402: Response,
  finalUrl: string,
  init: RequestInit,
  opts: PennyFetchOptions,
  priceChanged: boolean,
): Promise<Response> {
  const adapter = detectProtocol(res402, deps.adapters);
  const builder = deps.builders[adapter.id];
  if (builder === undefined) {
    throw new PennyError('UNSUPPORTED_PROTOCOL', `No payment builder for ${adapter.id}`);
  }
  const req = validateRequest(await adapter.parse(res402, finalUrl), deps.wallet, {
    supportedAssets: deps.context.supportedAssets,
  });
  const device = await deps.device();
  const ctxDeps: ContextDeps = {
    ...deps.context,
    wallet: deps.walletReader,
    queue: deps.queue,
    store: deps.store,
    now: deps.now,
    walletContractId: deps.wallet.contractId,
  };
  const ctx = await buildDecisionContext(ctxDeps, req, device);
  let decision = decide(req, ctx);
  // A changed price always goes back to the user, even under the auto-pay limit, and the sheet says why.
  if (priceChanged && decision.kind !== 'deny') decision = { kind: 'ask', reason: 'price_changed' };

  if (decision.kind === 'deny') {
    throw new PennyError(DENY_CODES[decision.reason], `Payment refused: ${decision.reason}`, {
      requestId: req.id,
    });
  }
  if (decision.kind === 'ask') {
    const answer = await opts.approver.ask(req, decision);
    const now = deps.now();
    const rule = await deps.store.siteRules.get(req.origin);
    if (!answer.approved) {
      await deps.store.siteRules.put(withRejection(rule, req.origin, now));
      throw new PennyError('USER_REJECTED', 'You declined this payment', { requestId: req.id });
    }
    if (answer.trustSite) await deps.store.siteRules.put(withTrust(rule, req.origin, now));
  }

  // Balance and cap were read before the approval wait; re-check against what is reserved NOW, so
  // payments approved together can't overspend (CH4).
  const admit = (reservedBefore: bigint) => {
    if (req.amount > ctx.balance - reservedBefore) {
      throw new PennyError('INSUFFICIENT_FUNDS', 'Not enough USDC for queued payments', {
        requestId: req.id,
      });
    }
    if (req.amount > ctx.capRemaining - reservedBefore) {
      throw new PennyError('OVER_CAP', 'Daily limit reached with queued payments', {
        requestId: req.id,
      });
    }
  };

  let outcome: { response: Response; receipt: Receipt };
  try {
    outcome = await deps.queue.enqueue(
      device.id,
      req,
      () => signAndSend(deps, adapter, builder, req, device, finalUrl, init, opts.surface),
      admit,
    );
  } finally {
    deps.walletReader.invalidate();
  }
  if (decision.kind === 'auto') {
    const rule = await deps.store.siteRules.get(req.origin);
    await deps.store.siteRules.put(withAutoPay(rule, req.origin, deps.now()));
  }

  const { response, receipt } = outcome;
  if (receipt.failureReason === 'PRICE_CHANGED' && !priceChanged) {
    // Ask once more at the new price; a second change in a row is refused.
    return payFor(deps, response, finalUrl, init, opts, true);
  }
  if (receipt.status === 'failed') {
    throw new PennyError(
      receipt.failureReason ?? 'SETTLEMENT_FAILED',
      'The payment did not go through',
      {
        requestId: req.id,
      },
    );
  }
  return response;
}

async function signAndSend(
  deps: PipelineDeps,
  adapter: ProtocolAdapter,
  builder: PaymentBuilder,
  req: PaymentRequest,
  device: DeviceKey,
  finalUrl: string,
  init: RequestInit,
  surface: Surface,
): Promise<{ response: Response; receipt: Receipt }> {
  const save = async (r: Receipt): Promise<Receipt> => {
    await deps.store.receipts.put(r);
    return r;
  };
  // Persist before signing, so a worker killed mid-payment can be reconciled on startup.
  let receipt = await save(createReceipt(req, device.id, surface, deps.now()));
  receipt = await save(transition(receipt, 'signing', deps.now()));

  let signed: SignedPayment;
  try {
    const expiresAtLedger = expiryLedger(await deps.clock.recentCloses(), req.timeoutSeconds);
    const session = deps.signer.forRequest(req.id, expiresAtLedger);
    const built = await builder(req, session);
    signed = {
      requestId: req.id,
      authEntriesXdr: built.authEntriesXdr,
      retryHeaders: built.retryHeaders,
      deviceId: device.id,
      signedAt: deps.now(),
      expiresAtLedger,
    };
  } catch (e) {
    const code: PennyErrorCode = e instanceof PennyError ? e.code : 'SIGNING_FAILED';
    await save(transition(receipt, 'failed', deps.now(), { failureReason: code }));
    throw e instanceof PennyError
      ? e
      : new PennyError('SIGNING_FAILED', 'Could not sign the payment', {
          requestId: req.id,
          cause: e,
        });
  }
  // The signed payload is saved BEFORE it is sent: any later retry resends exactly this (D15).
  receipt = await save(transition(receipt, 'submitted', deps.now(), { signed }));

  let response: Response;
  try {
    response = await deps.fetch(
      finalUrl,
      retryInit(adapter, req, receipt, { ...init, redirect: 'follow' }),
    );
  } catch (e) {
    // No response: the payment may or may not have settled. Reconcile by chain lookup, never re-sign.
    receipt = await save(transition(receipt, 'unknown', deps.now()));
    throw new PennyError('NETWORK_ERROR', 'No response from the site; checking the payment', {
      requestId: req.id,
      cause: e,
    });
  }

  const result = adapter.parseReceipt(response, req);
  let status = result.status ?? 'unknown';
  let failureReason = result.failureReason;
  if (
    status === 'failed' &&
    response.status === 402 &&
    (await priceChangedOn(adapter, response, finalUrl, req))
  ) {
    failureReason = 'PRICE_CHANGED';
  }
  if (status === 'queued' || status === 'signing' || status === 'submitted') status = 'unknown';
  const patch: { txHash?: string; failureReason?: PennyErrorCode } = {};
  if (result.txHash !== undefined) patch.txHash = result.txHash;
  if (failureReason !== undefined) patch.failureReason = failureReason;
  receipt = await save(transition(receipt, status, deps.now(), patch));
  return { response, receipt };
}

/** A 402 after paying, asking a different amount: the price changed between the two requests. */
async function priceChangedOn(
  adapter: ProtocolAdapter,
  response: Response,
  finalUrl: string,
  req: PaymentRequest,
): Promise<boolean> {
  try {
    const again = await adapter.parse(response.clone(), finalUrl);
    return again.amount !== req.amount;
  } catch {
    return false;
  }
}
