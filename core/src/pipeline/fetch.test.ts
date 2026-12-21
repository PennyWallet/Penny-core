/**
 * penny.fetch end to end with mocked fetch: the real x402 adapter on recorded fixtures, the real Dexie
 * store (fake-indexeddb), queue and device signer guard. One test per outcome in FLOW.md §3.3.
 *
 * Roadmap: R3.13
 */
import { Keypair } from '@stellar/stellar-sdk';
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@x402/core/http';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEVICE } from '../../test/devices.js';
import { readFixture, toResponse } from '../../test/load-fixture.js';
import { ACCOUNT_WASM_HASH_V080, TESTNET_PASSPHRASE, TESTNET_USDC } from '../config/networks.js';
import { PennyError } from '../errors.js';
import { createX402Adapter } from '../protocols/x402.js';
import type { PaymentBuilder } from '../protocols/x402-payment.js';
import { createPaymentQueue } from '../queue/payment-queue.js';
import { createDeviceSigner } from '../signing/signer.js';
import { createDexieStore, PennyDb } from '../storage/dexie-store.js';
import type { Store } from '../storage/types.js';
import type { Decision, PaymentRequest, Receipt, WalletRecord } from '../types.js';
import { retryInit } from './retry.js';
import { pennyFetch, type ApprovalResult, type PipelineDeps } from './fetch.js';

const NOW = 1_800_000_000_000;
const URL_ = 'http://localhost:8799/article';
const WALLET: WalletRecord = {
  contractId: 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP',
  network: 'stellar:testnet',
  label: 'Test',
  createdAt: 0,
};
const VERIFIER = 'CCWXZSBZ3G2DMV6QCWWEWKPTHPWHG2QE2SAZZVIY7GF64E7W7JXAAQG7';

/** The recorded 402, optionally at another price (re-encoded with the library's own encoder). */
function quote(amount?: string): Response {
  const rec = readFixture('x402-v2-402.json');
  if (amount === undefined) return toResponse(rec);
  const required = decodePaymentRequiredHeader(
    rec.headers['payment-required'] ?? '',
  ) as unknown as {
    accepts: Array<Record<string, unknown>>;
  };
  for (const o of required.accepts) o['amount'] = amount;
  return toResponse({
    ...rec,
    headers: { ...rec.headers, 'payment-required': encodePaymentRequiredHeader(required as never) },
  });
}
const paid = (status = 200) => toResponse({ ...readFixture('x402-v2-paid-200.json'), status });

type Step = Response | Error | ((init: RequestInit | undefined) => Response | Promise<Response>);

interface Harness {
  deps: PipelineDeps;
  store: Store;
  calls: Array<{ url: string; init: RequestInit | undefined }>;
  asks: Array<{ req: PaymentRequest; decision: Extract<Decision, { kind: 'ask' }> }>;
  builds: string[];
  approver: {
    ask: (req: PaymentRequest, d: Extract<Decision, { kind: 'ask' }>) => Promise<ApprovalResult>;
  };
}

let n = 0;
function harness(
  steps: Step[],
  opts: { balance?: bigint; answers?: ApprovalResult[] } = {},
): Harness {
  const db = new PennyDb(`pipe-${++n}`, { indexedDB: new IDBFactory(), IDBKeyRange });
  const store = createDexieStore(db);
  const calls: Harness['calls'] = [];
  const asks: Harness['asks'] = [];
  const builds: string[] = [];
  const answers = [...(opts.answers ?? [])];
  let id = 0;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const step = steps.shift();
    if (step === undefined) throw new Error('unexpected fetch');
    if (step instanceof Error) throw step;
    return typeof step === 'function' ? step(init) : step;
  }) as typeof fetch;
  const builder: PaymentBuilder = (req, session) => {
    builds.push(req.id);
    return Promise.resolve({
      retryHeaders: { 'PAYMENT-SIGNATURE': `signed:${req.id}:${session.expiresAtLedger}` },
      authEntriesXdr: ['AAAA'],
    });
  };
  const approver = {
    ask: (req: PaymentRequest, decision: Extract<Decision, { kind: 'ask' }>) => {
      asks.push({ req, decision });
      return Promise.resolve(
        answers.shift() ?? ({ approved: true, trustSite: false } as ApprovalResult),
      );
    },
  };
  const deps: PipelineDeps = {
    fetch: fakeFetch,
    adapters: [createX402Adapter({ now: () => NOW, newId: () => `req-${++id}` })],
    builders: { x402: builder },
    wallet: WALLET,
    walletReader: {
      balance: () => Promise.resolve(opts.balance ?? 20_000_000n),
      capUsage: () =>
        Promise.resolve({
          deviceId: DEVICE.id,
          spent: 0n,
          remaining: 50_000_000n,
          estimated: false,
          fetchedAt: NOW,
        }),
      invalidate: () => {},
    },
    device: () => Promise.resolve(DEVICE),
    queue: createPaymentQueue(),
    store,
    signer: createDeviceSigner({
      keyStore: {
        generate: () => Promise.reject(new Error()),
        remove: () => Promise.resolve(),
        sign: () => Promise.reject(new Error()),
      },
      deviceId: DEVICE.id,
      publicKey: Keypair.random().publicKey(),
      contextRuleId: DEVICE.contextRuleId,
      ed25519Verifier: VERIFIER,
      accountWasmHash: ACCOUNT_WASM_HASH_V080,
      networkPassphrase: TESTNET_PASSPHRASE,
    }),
    clock: {
      recentCloses: () =>
        Promise.resolve([
          { sequence: 99, closeTime: 1000 },
          { sequence: 100, closeTime: 1005 },
        ]),
    },
    context: { network: 'stellar:testnet', supportedAssets: [TESTNET_USDC] },
    now: () => NOW,
  };
  return { deps, store, calls, asks, builds, approver };
}

const trust = (store: Store) =>
  store.siteRules.put({
    origin: 'http://localhost:8799',
    trusted: true,
    trustedUntil: NOW + 86_400_000,
    rejectCount: 0,
    updatedAt: NOW,
  });
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e instanceof PennyError ? e.code : String(e)),
  );
const only = async (store: Store): Promise<Receipt> => {
  const all = await store.receipts.list();
  expect(all).toHaveLength(1);
  return all[0] as Receipt;
};

describe('penny.fetch pipeline', () => {
  let h: Harness;

  it('returns non-402 responses untouched', async () => {
    h = harness([new Response('free', { status: 200 })]);
    const res = await pennyFetch(h.deps, URL_, undefined, {
      approver: h.approver,
      surface: 'extension',
    });
    expect(await res.text()).toBe('free');
    expect(h.builds).toEqual([]);
  });

  it('refuses non-GET when getOnly is set (UNSUPPORTED_METHOD)', async () => {
    h = harness([quote()]);
    const p = pennyFetch(
      h.deps,
      URL_,
      { method: 'POST' },
      { approver: h.approver, surface: 'extension', getOnly: true },
    );
    expect(await code(p)).toBe('UNSUPPORTED_METHOD');
    expect(h.builds).toEqual([]);
  });

  it('pays a trusted site under the auto-pay limit without asking, and records the receipt', async () => {
    h = harness([quote(), paid()]);
    await trust(h.store);
    const res = await pennyFetch(h.deps, URL_, undefined, {
      approver: h.approver,
      surface: 'extension',
    });
    expect(res.status).toBe(200);
    expect(h.asks).toEqual([]);
    const r = await only(h.store);
    expect(r).toMatchObject({ status: 'settled', amount: 500_000n, resourcePath: '/article' });
    expect(r.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.signed).toBeUndefined();
    expect((await h.store.siteRules.get('http://localhost:8799'))?.lastAutoPayAt).toBe(NOW);
    // The paid retry carried the stored header, once, to the same URL.
    expect(new Headers(h.calls[1]?.init?.headers).get('PAYMENT-SIGNATURE')).toBe(
      'signed:req-1:124',
    );
  });

  it('uses the final URL after redirects for origin, site rules and the paid retry', async () => {
    const redirected = quote();
    Object.defineProperty(redirected, 'url', { value: 'https://shop.test/final?utm=x' });
    h = harness([redirected, paid()]);
    await pennyFetch(h.deps, 'https://short.test/a', undefined, {
      approver: h.approver,
      surface: 'web',
    });
    expect(h.asks[0]?.req.origin).toBe('https://shop.test');
    expect(h.calls[1]?.url).toBe('https://shop.test/final?utm=x');
    expect(await only(h.store)).toMatchObject({
      origin: 'https://shop.test',
      resourcePath: '/final',
    });
  });

  it('never signs before approval, and a rejection signs nothing and counts toward muting', async () => {
    h = harness([quote(), quote(), quote()], {
      answers: [{ approved: false }, { approved: false }, { approved: false }],
    });
    const ask = h.approver.ask;
    h.approver.ask = (req, d) => {
      expect(h.builds).toEqual([]);
      expect(h.deps.signer.hasSigned(req.id)).toBe(false);
      return ask(req, d);
    };
    for (let i = 0; i < 3; i++) {
      expect(
        await code(
          pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' }),
        ),
      ).toBe('USER_REJECTED');
    }
    expect(h.builds).toEqual([]);
    expect(await h.store.receipts.list()).toEqual([]);
    expect((await h.store.siteRules.get('http://localhost:8799'))?.mutedUntil).toBe(
      NOW + 3_600_000,
    );
  });

  it('approval with "trust this site" stores trust for 30 days', async () => {
    h = harness([quote(), paid()], { answers: [{ approved: true, trustSite: true }] });
    await pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' });
    expect(h.asks[0]?.decision).toEqual({ kind: 'ask', reason: 'untrusted_site' });
    expect(await h.store.siteRules.get('http://localhost:8799')).toMatchObject({
      trusted: true,
      trustedUntil: NOW + 30 * 86_400_000,
    });
  });

  it('signs once and stores the signed payload before sending', async () => {
    let seenAtSend: Receipt | undefined;
    h = harness([
      quote(),
      async () => {
        seenAtSend = (await h.store.receipts.list())[0];
        return paid();
      },
    ]);
    await pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' });
    expect(seenAtSend?.status).toBe('submitted');
    expect(seenAtSend?.signed?.retryHeaders).toEqual({ 'PAYMENT-SIGNATURE': 'signed:req-1:124' });
    expect(h.builds).toEqual(['req-1']);
    expect(() => h.deps.signer.forRequest('req-1', 1)).toThrow(
      expect.objectContaining({ code: 'SIGNING_FAILED' }) as Error,
    );
  });

  it('retry resends the same signed payload and cannot run without one', async () => {
    h = harness([quote(), new TypeError('connection reset')]);
    expect(
      await code(
        pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' }),
      ),
    ).toBe('NETWORK_ERROR');
    const r = await only(h.store);
    const adapter = h.deps.adapters[0];
    if (!adapter) throw new Error('no adapter');
    const req = { id: r.id } as PaymentRequest;
    const first = new Headers(retryInit(adapter, req, r).headers).get('PAYMENT-SIGNATURE');
    const second = new Headers(retryInit(adapter, req, r).headers).get('PAYMENT-SIGNATURE');
    expect(first).toBe('signed:req-1:124');
    expect(second).toBe(first);
    expect(h.builds).toEqual(['req-1']);
    expect(() =>
      retryInit(adapter, req, { ...r, signed: undefined } as unknown as Receipt),
    ).toThrow(expect.objectContaining({ code: 'SIGNING_FAILED' }) as Error);
  });

  it('no response becomes unknown, keeping the payload for reconciliation by tx hash', async () => {
    h = harness([quote(), new TypeError('offline')]);
    await code(pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' }));
    const r = await only(h.store);
    expect(r.status).toBe('unknown');
    expect(r.signed?.retryHeaders).toBeDefined();
    expect(await h.store.receipts.inFlight()).toHaveLength(1);
  });

  it('price change on retry re-asks and never pays more silently', async () => {
    // The 402 that answers the paid retry is the new quote; the re-ask pays it without refetching.
    h = harness([quote(), quote('900000'), paid()]);
    await trust(h.store);
    await pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' });
    // First payment was auto (trusted, 0.05); the new price had to be asked even though 0.09 < 0.10.
    expect(h.asks.map((a) => [a.decision, a.req.amount])).toEqual([
      [{ kind: 'ask', reason: 'price_changed' }, 900_000n],
    ]);
    const receipts = await h.store.receipts.list();
    expect(receipts.map((r) => [r.amount, r.status, r.failureReason ?? null]).sort()).toEqual(
      [
        [500_000n, 'failed', 'PRICE_CHANGED'],
        [900_000n, 'settled', null],
      ].sort(),
    );
  });

  it('a declined new price ends the payment', async () => {
    h = harness([quote(), quote('900000')], {
      answers: [{ approved: true, trustSite: false }, { approved: false }],
    });
    expect(
      await code(
        pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' }),
      ),
    ).toBe('USER_REJECTED');
    expect(h.builds).toEqual(['req-1']);
  });

  it('a second 402 at the same price is MERCHANT_REJECTED, not a re-ask', async () => {
    h = harness([quote(), quote()]);
    expect(
      await code(
        pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' }),
      ),
    ).toBe('MERCHANT_REJECTED');
    expect(h.asks).toHaveLength(1);
    expect((await only(h.store)).failureReason).toBe('MERCHANT_REJECTED');
  });

  it('settled but non-2xx becomes paid_not_delivered', async () => {
    h = harness([quote(), paid(502)]);
    const res = await pennyFetch(h.deps, URL_, undefined, {
      approver: h.approver,
      surface: 'extension',
    });
    expect(res.status).toBe(502);
    expect(await only(h.store)).toMatchObject({ status: 'paid_not_delivered' });
  });

  it('deny decisions never reach the signer or create a receipt', async () => {
    h = harness([quote()], { balance: 100n });
    expect(
      await code(
        pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' }),
      ),
    ).toBe('INSUFFICIENT_FUNDS');
    expect(h.asks).toEqual([]);
    expect(h.builds).toEqual([]);
    expect(await h.store.receipts.list()).toEqual([]);
  });

  it('a signing failure fails the receipt and sends nothing', async () => {
    h = harness([quote()]);
    h.deps.builders = { x402: () => Promise.reject(new Error('kit exploded')) };
    expect(
      await code(
        pennyFetch(h.deps, URL_, undefined, { approver: h.approver, surface: 'extension' }),
      ),
    ).toBe('SIGNING_FAILED');
    expect(h.calls).toHaveLength(1);
    expect(await only(h.store)).toMatchObject({
      status: 'failed',
      failureReason: 'SIGNING_FAILED',
    });
  });

  beforeEach(() => {
    h = undefined as unknown as Harness;
  });
});
