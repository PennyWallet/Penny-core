/**
 * penny.fetch: 402 → detect → parse (final URL) → validate → decide → approve → queue (reserve, re-check)
 * → persist receipt → sign ONCE → persist signed payload → send → receipt.
 * Never signs before approval or for a denied request, never re-signs on retry, and a changed price is
 * asked again, never paid silently (FLOW.md §3.3, D15).
 *
 * Roadmap: R3.13 · Req: PAY3, PAY6, PAY8, PAY9 · Design: ARCHITECTURE.md §6.1, FLOW.md §3.3
 */
import { buildDecisionContext, siteSpentInLastDay, type ContextDeps } from '../decide/context.js';
import { decide } from '../decide/decide.js';
import { PennyError, type PennyErrorCode } from '../errors.js';
import type { Logger, Platform } from '../platform.js';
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
  DecisionContext,
  DenyReason,
  DeviceKey,
  PaymentRequest,
  Receipt,
  SignedPayment,
  Surface,
  WalletRecord,
} from '../types.js';
import type { WalletReader } from '../wallet/wallet-service.js';
import { headersForOtherSite, sameOrigin } from './redirect.js';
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
  /** Runs `work` alone among everything sharing this store (see Platform.exclusive). */
  exclusive?: Platform['exclusive'];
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
  if (sameOrigin(url, finalUrl)) return payFor(deps, first, finalUrl, init ?? {}, opts);
  // Redirected to another site: it doesn't get the caller's login, and never a repeated form or body.
  if (method !== 'GET' && method !== 'HEAD') {
    throw new PennyError(
      'UNSUPPORTED_METHOD',
      `This ${method} request was sent on to ${new URL(finalUrl).host}. Nothing was paid: call that address directly`,
    );
  }
  const safe = { ...init, headers: headersForOtherSite(init?.headers) };
  return payFor(deps, first, finalUrl, safe, opts);
}

async function payFor(
  deps: PipelineDeps,
  res402: Response,
  finalUrl: string,
  init: RequestInit,
  opts: PennyFetchOptions,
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
  const decision = decide(req, ctx);

  const askUser = async (ask: AskDecision): Promise<void> => {
    const answer = await opts.approver.ask(req, ask);
    const now = deps.now();
    const rule = await deps.store.siteRules.get(req.origin);
    if (!answer.approved) {
      await deps.store.siteRules.put(withRejection(rule, req.origin, now));
      throw new PennyError('USER_REJECTED', 'You declined this payment', { requestId: req.id });
    }
    if (answer.trustSite) await deps.store.siteRules.put(withTrust(rule, req.origin, now));
  };

  if (decision.kind === 'deny') throw denied(req, decision.reason);
  let approved = false;
  if (decision.kind === 'ask') {
    await askUser(decision);
    approved = true;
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

  const payInTurn = (): Promise<Sent | AskDecision> =>
    deps.queue.enqueue(
      device.id,
      req,
      async () => {
        const start = await claimSiteLimits(deps, ctx, req, device, opts.surface, approved);
        if ('kind' in start) return start;
        try {
          return await signAndSend(deps, adapter, builder, req, device, finalUrl, init, start);
        } finally {
          // Again at the end: the 10 s between automatic payments count from when this one finished.
          if (!approved) await markAutoPay(deps, req);
        }
      },
      admit,
    );

  let outcome: Sent | AskDecision;
  try {
    outcome = await payInTurn();
    if ('kind' in outcome) {
      // Fine when it was requested, but payments ahead of it changed the answer: ask before signing anything.
      await askUser(outcome);
      approved = true;
      outcome = await payInTurn();
    }
  } finally {
    deps.walletReader.invalidate();
  }
  if ('kind' in outcome) throw new PennyError('USER_REJECTED', 'This payment needs your approval');

  const { response, receipt, refused } = outcome;
  if (refused && receipt.failureReason === 'PRICE_CHANGED') {
    // The site can still use the first signature, so signing the new price too could pay twice (D50).
    throw new PennyError(
      'PRICE_CHANGED',
      `${req.displayDomain} refused your payment and asks a different price now. It could still take the first payment for up to 2 minutes, so Penny stopped. Look at your payments before you try again`,
      { requestId: req.id },
    );
  }
  if (refused) {
    throw new PennyError(
      receipt.failureReason ?? 'SETTLEMENT_FAILED',
      "The site says the payment didn't go through. Penny is checking that on the chain, so look at your payments before you try again",
      { requestId: req.id },
    );
  }
  return response;
}

type AskDecision = Extract<Decision, { kind: 'ask' }>;
interface Sent {
  response: Response;
  receipt: Receipt;
  /** The site answered that it wasn't paid. Only its word: the receipt stays `unknown` until the chain says. */
  refused: boolean;
}

const denied = (req: PaymentRequest, reason: DenyReason): PennyError =>
  new PennyError(DENY_CODES[reason], `Payment refused: ${reason}`, { requestId: req.id });

async function markAutoPay(deps: PipelineDeps, req: PaymentRequest): Promise<void> {
  const rule = await deps.store.siteRules.get(req.origin);
  await deps.store.siteRules.put(withAutoPay(rule, req.origin, deps.now()));
}

/**
 * This payment's turn: runs the same `decide()` on the site's spending and last automatic payment as they are
 * NOW, and records the payment in the same step, so requests made at the same moment can't each pass on the same
 * old numbers (E1). `exclusive` extends that to other tabs. Returns the saved receipt, or the question to ask.
 */
async function claimSiteLimits(
  deps: PipelineDeps,
  before: DecisionContext,
  req: PaymentRequest,
  device: DeviceKey,
  surface: Surface,
  approved: boolean,
): Promise<Receipt | AskDecision> {
  const claim = async (): Promise<Receipt | AskDecision> => {
    const [site, receipts] = await Promise.all([
      deps.store.siteRules.get(req.origin),
      deps.store.receipts.list({ origin: req.origin }),
    ]);
    const now = deps.now();
    const siteSpentToday = siteSpentInLastDay(receipts, req.origin, now);
    // `reserved` is 0: `admit` has just checked balance and cap, and the reservation is now our own.
    const decision = decide(req, { ...before, now, site, siteSpentToday, reserved: 0n });
    // The user's yes to this payment is newer than a mute, but it doesn't raise any limit.
    if (decision.kind === 'deny' && !(approved && decision.reason === 'site_muted'))
      throw denied(req, decision.reason);
    if (decision.kind === 'ask' && !approved) return decision;
    if (!approved) await markAutoPay(deps, req);
    // Persisted before signing, so a worker killed mid-payment can be reconciled on startup.
    const receipt = createReceipt(req, device.id, surface, now);
    await deps.store.receipts.put(receipt);
    return receipt;
  };
  return deps.exclusive === undefined ? claim() : deps.exclusive('penny-site-limits', claim);
}

async function signAndSend(
  deps: PipelineDeps,
  adapter: ProtocolAdapter,
  builder: PaymentBuilder,
  req: PaymentRequest,
  device: DeviceKey,
  finalUrl: string,
  init: RequestInit,
  claimed: Receipt,
): Promise<Sent> {
  const save = async (r: Receipt): Promise<Receipt> => {
    await deps.store.receipts.put(r);
    return r;
  };
  let receipt = await save(transition(claimed, 'signing', deps.now()));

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
  // The site holds a signed payment it can still use, so its "not paid" is no proof: the receipt stays `unknown`,
  // counts toward the site's budget, and is settled or failed by what the chain shows (D39).
  const refused = status === 'failed';
  if (status !== 'settled' && status !== 'paid_not_delivered') status = 'unknown';
  const patch: { txHash?: string; failureReason?: PennyErrorCode } = {};
  if (result.txHash !== undefined) patch.txHash = result.txHash;
  if (failureReason !== undefined) patch.failureReason = failureReason;
  receipt = await save(transition(receipt, status, deps.now(), patch));
  return { response, receipt, refused };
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
