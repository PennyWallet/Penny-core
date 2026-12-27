/**
 * createPenny wiring and the public surface of @penny/core.
 *
 * Roadmap: R3.17
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { DAY_MS, siteSpentInLastDay } from './decide/context.js';
import { DEVICE } from '../test/devices.js';
import * as core from './index.js';
import { createDexieKeyStore, createDexieStore, PennyDb } from './storage/dexie-store.js';
import type { ChainIo } from './penny.js';
import type { Receipt } from './types.js';

const CONFIG: core.PennyConfig = {
  network: 'stellar:testnet',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  indexerUrl: 'https://testnet.mercurydata.app/rest/smart-account-indexer',
  usdcSac: core.TESTNET_USDC.contract,
  usdcIssuer: core.TESTNET_USDC.issuer,
  accountWasmHash: core.ACCOUNT_WASM_HASH_V080,
  webauthnVerifier: StrKey.encodeContract(new Uint8Array(32).fill(1) as never),
  ed25519Verifier: StrKey.encodeContract(new Uint8Array(32).fill(2) as never),
  spendingLimitPolicy: StrKey.encodeContract(new Uint8Array(32).fill(3) as never),
  relayerUrl: 'http://localhost:8787/relay',
  pwaOrigin: 'http://localhost:5173',
  merchantsOrigin: 'http://localhost:8787',
};

let n = 0;
function setup(fetchImpl: typeof fetch = () => Promise.resolve(new Response('ok'))) {
  const db = new PennyDb(`penny-${++n}`, { indexedDB: new IDBFactory(), IDBKeyRange });
  const store = createDexieStore(db);
  const lookups: string[] = [];
  const chain: ChainIo = {
    reader: {
      usdcBalance: () => Promise.resolve({ amount: 0n, ledger: 1 }),
      spendingLimitData: () => Promise.reject(new Error('unused')),
    },
    rules: { getRule: () => Promise.resolve(undefined) },
    listRules: () => Promise.resolve([]),
    clock: { recentCloses: () => Promise.resolve([]) },
    lookup: (r) => (lookups.push(r.id), Promise.resolve({ status: 'settled', txHash: 'tx' })),
  };
  const penny = core.createPenny(
    {
      store,
      keyStore: createDexieKeyStore(db),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => 1_000,
      openUrl: () => {},
      fetch: fetchImpl,
    },
    CONFIG,
    chain,
  );
  return { penny, store, lookups };
}
const approver = { ask: () => Promise.resolve({ approved: false } as const) };

describe('createPenny', () => {
  it('refuses to pay before a wallet is set up, and on a surface that is not paired', async () => {
    const { penny, store } = setup();
    await expect(
      penny.fetch('https://x.test', undefined, { approver, surface: 'extension' }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await store.wallet.set({
      contractId: 'CWALLET',
      network: 'stellar:testnet',
      label: 'Me',
      createdAt: 0,
    });
    await store.devices.put({ ...DEVICE, surface: 'web' });
    await store.devices.put({ ...DEVICE, id: 'old-ext', revoked: true });
    await expect(
      penny.fetch('https://x.test', undefined, { approver, surface: 'extension' }),
    ).rejects.toMatchObject({
      code: 'DEVICE_REVOKED',
    });
  });

  it("ignores another wallet's device, and uses it again after switching back", async () => {
    const { penny, store } = setup(() => Promise.resolve(new Response('free page')));
    const use = (contractId: string) =>
      store.wallet.set({ contractId, network: 'stellar:testnet', label: 'Me', createdAt: 0 });
    const pay = () =>
      penny.fetch('https://x.test', undefined, { approver, surface: DEVICE.surface });
    await store.devices.put(DEVICE);
    await use('COTHER');
    await expect(pay()).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
    expect(await penny.wallet.listDevices('COTHER')).toEqual([]);
    await use('CWALLET');
    expect((await pay()).status).toBe(200);
    expect(await penny.wallet.listDevices('CWALLET')).toEqual([DEVICE]);
  });

  it('passes non-402 responses through once paired', async () => {
    const { penny, store } = setup(() => Promise.resolve(new Response('free page')));
    await store.wallet.set({
      contractId: 'CWALLET',
      network: 'stellar:testnet',
      label: 'Me',
      createdAt: 0,
    });
    await store.devices.put(DEVICE);
    const res = await penny.fetch('https://x.test', undefined, { approver, surface: 'extension' });
    expect(await res.text()).toBe('free page');
  });

  it('builds pairing links on the configured PWA origin and verifies against the chain', async () => {
    const { penny } = setup();
    const pk = Keypair.random().publicKey();
    const url = penny.pairing.approveUrl({
      publicKey: pk,
      label: 'Chrome',
      surface: 'extension',
      capUsdc: '50000000',
    });
    expect(url.startsWith('http://localhost:5173/approve#')).toBe(true);
    expect(await penny.pairing.code(pk)).toMatch(/^[A-Z2-7]{6}$/);
    expect(await penny.pairing.verify({ contractId: CONFIG.usdcSac, ruleId: 1 }, pk)).toEqual({
      ok: false,
      reason: 'rule not found',
    });
  });

  it('reconciles in-flight receipts on startup through the chain lookup', async () => {
    const { penny, store, lookups } = setup();
    const signed = {
      requestId: 'r1',
      authEntriesXdr: [],
      retryHeaders: {},
      deviceId: DEVICE.id,
      signedAt: 1,
      expiresAtLedger: 1,
    };
    const r = {
      id: 'r1',
      status: 'submitted',
      protocol: 'x402',
      origin: 'https://x.test',
      displayDomain: 'x.test',
      resourcePath: '/a',
      asset: { code: 'USDC', contract: CONFIG.usdcSac },
      amount: 1n,
      payTo: 'GM',
      signed,
      deviceId: DEVICE.id,
      surface: 'extension',
      createdAt: 1,
    } as Receipt;
    await store.receipts.put(r);
    expect((await penny.receipts.reconcile()).map((x) => x.status)).toEqual(['settled']);
    expect(lookups).toEqual(['r1']);
    expect((await penny.receipts.list())[0]?.txHash).toBe('tx');
  });

  it("clearing history doesn't reset a site's daily budget", async () => {
    const { penny, store } = setup(); // its clock says 1_000
    const paid = (id: string, createdAt: number): Receipt => ({
      id,
      status: 'settled',
      protocol: 'x402',
      origin: 'https://x.test',
      displayDomain: 'x.test',
      resourcePath: '/a',
      asset: { code: 'USDC', contract: CONFIG.usdcSac },
      amount: 9_000_000n,
      payTo: 'GM',
      deviceId: DEVICE.id,
      surface: 'web',
      createdAt,
    });
    await store.receipts.put(paid('a day ago', 1_000 - DAY_MS));
    await store.receipts.put(paid('just under a day', 1_001 - DAY_MS));
    const spent = async () =>
      siteSpentInLastDay(await store.receipts.list(), 'https://x.test', 1_000);
    const before = await spent();
    await penny.receipts.clearHistory();
    expect((await penny.receipts.list()).map((r) => r.id)).toEqual(['just under a day']);
    expect(await spent()).toBe(before);
  });
});

describe('public API (index.ts)', () => {
  it('exports the entry point, config, storage and chain helpers', () => {
    for (const name of [
      'createPenny',
      'parseConfig',
      'createDexieStore',
      'createDexieKeyStore',
      'rpcChainReader',
      'rpcLedgerClock',
      'parseApproveFragment',
      'parseAmount',
      'serializeAmount',
      'PennyError',
    ]) {
      expect(typeof (core as Record<string, unknown>)[name]).toBe('function');
    }
  });

  it('keeps decision, signing and protocol internals private', () => {
    for (const name of [
      'decide',
      'pennyFetch',
      'createDeviceSigner',
      'createX402Adapter',
      'transition',
      'expiryLedger',
    ]) {
      expect((core as Record<string, unknown>)[name]).toBeUndefined();
    }
  });
});

describe('sellerAt', () => {
  const page = (accepts: Record<string, unknown>) =>
    setup(() =>
      Promise.resolve(
        new Response('pay', {
          status: 402,
          headers: {
            'PAYMENT-REQUIRED': btoa(
              JSON.stringify({
                x402Version: 2,
                resource: { url: 'https://shop.test/a' },
                accepts: [
                  {
                    scheme: 'exact',
                    network: 'stellar:testnet',
                    amount: '500000',
                    asset: core.TESTNET_USDC.contract,
                    payTo: Keypair.random().publicKey(),
                    maxTimeoutSeconds: 60,
                    extra: { areFeesSponsored: true },
                    ...accepts,
                  },
                ],
              }),
            ),
          },
        }),
      ),
    ).penny.sellerAt('https://shop.test:8443/a');

  it('names who a page asks to be paid, before there is a wallet', async () => {
    const payTo = Keypair.random().publicKey();
    expect(await page({ payTo })).toEqual({ address: payTo, name: 'shop.test:8443' });
  });

  it('refuses a page that is free, or that asks for something else than testnet USDC', async () => {
    await expect(setup().penny.sellerAt('https://shop.test/')).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await expect(page({ payTo: 'nobody' })).rejects.toBeInstanceOf(core.PennyError);
    await expect(
      page({ asset: StrKey.encodeContract(new Uint8Array(32).fill(8) as never) }),
    ).rejects.toBeInstanceOf(core.PennyError);
  });
});
