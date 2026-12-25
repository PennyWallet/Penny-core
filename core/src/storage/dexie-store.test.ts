/**
 * Dexie store round trips on fake-indexeddb: AmountStr at the boundary, no query strings, history clearing,
 * in-flight lookup, defaults, and non-extractable device keys.
 *
 * Roadmap: R3.14
 */
import { StrKey } from '@stellar/stellar-sdk';
import { Dexie } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { TESTNET_USDC } from '../config/networks.js';
import type { DeviceKey, Receipt, ReceiptStatus } from '../types.js';
import { createDexieKeyStore, createDexieStore, PennyDb } from './dexie-store.js';
import { DEFAULT_SETTINGS } from './rows.js';

let db: PennyDb;
let n = 0;
beforeEach(() => {
  db = new PennyDb(`penny-test-${++n}`, { indexedDB: new IDBFactory(), IDBKeyRange });
});

const receipt = (id: string, status: ReceiptStatus, over: Partial<Receipt> = {}): Receipt => ({
  id,
  status,
  protocol: 'x402',
  origin: 'https://shop.test',
  displayDomain: 'shop.test',
  resourcePath: '/article',
  asset: { code: TESTNET_USDC.code, contract: TESTNET_USDC.contract },
  amount: 500_000n,
  payTo: 'GMERCHANT',
  deviceId: 'dev',
  surface: 'extension',
  createdAt: 1000,
  ...over,
});

describe('dexie store', () => {
  it('round-trips a receipt, storing the amount as a decimal string', async () => {
    const store = createDexieStore(db);
    const r = receipt('a', 'submitted', {
      amount: 12_345_678_901_234n,
      signed: {
        requestId: 'a',
        authEntriesXdr: ['AAAA'],
        retryHeaders: { 'PAYMENT-SIGNATURE': 'x' },
        deviceId: 'dev',
        signedAt: 1,
        expiresAtLedger: 9,
      },
    });
    await store.receipts.put(r);
    expect(await store.receipts.get('a')).toEqual(r);
    const raw = await db.receipts.get('a');
    expect(raw?.amount).toBe('12345678901234');
    expect(await store.receipts.get('missing')).toBeUndefined();
  });

  it('refuses a receipt path with a query string or fragment (E18)', async () => {
    const store = createDexieStore(db);
    await expect(
      store.receipts.put(receipt('a', 'queued', { resourcePath: '/a?token=x' })),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(
      store.receipts.put(receipt('b', 'queued', { resourcePath: '/a#x' })),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('lists newest first, by origin and with a limit', async () => {
    const store = createDexieStore(db);
    await store.receipts.put(receipt('old', 'settled', { createdAt: 1 }));
    await store.receipts.put(receipt('new', 'settled', { createdAt: 3 }));
    await store.receipts.put(
      receipt('other', 'settled', { createdAt: 2, origin: 'https://b.test' }),
    );
    expect((await store.receipts.list()).map((r) => r.id)).toEqual(['new', 'other', 'old']);
    expect((await store.receipts.list({ limit: 1 })).map((r) => r.id)).toEqual(['new']);
    expect((await store.receipts.list({ origin: 'https://shop.test' })).map((r) => r.id)).toEqual([
      'new',
      'old',
    ]);
  });

  it('inFlight returns queued, signing, submitted and unknown, oldest first', async () => {
    const store = createDexieStore(db);
    const statuses: ReceiptStatus[] = [
      'unknown',
      'settled',
      'queued',
      'failed',
      'signing',
      'paid_not_delivered',
      'submitted',
    ];
    for (const [i, s] of statuses.entries())
      await store.receipts.put(receipt(s, s, { createdAt: i }));
    expect((await store.receipts.inFlight()).map((r) => r.status)).toEqual([
      'unknown',
      'queued',
      'signing',
      'submitted',
    ]);
  });

  it('clearHistory deletes finished receipts and keeps in-flight ones', async () => {
    const store = createDexieStore(db);
    for (const s of ['settled', 'failed', 'paid_not_delivered', 'submitted', 'unknown'] as const) {
      await store.receipts.put(receipt(s, s, { createdAt: 1_000 }));
    }
    await store.receipts.clearHistory(1_000);
    expect((await store.receipts.list()).map((r) => r.status).sort()).toEqual([
      'submitted',
      'unknown',
    ]);
  });

  it('clearHistory keeps payments newer than the cutoff, except failed ones', async () => {
    const store = createDexieStore(db);
    await store.receipts.put(receipt('at', 'settled', { createdAt: 1_000 }));
    await store.receipts.put(receipt('after', 'settled', { createdAt: 1_001 }));
    await store.receipts.put(receipt('undelivered', 'paid_not_delivered', { createdAt: 1_001 }));
    await store.receipts.put(receipt('failed', 'failed', { createdAt: 1_001 }));
    await store.receipts.clearHistory(1_000);
    expect((await store.receipts.list()).map((r) => r.id).sort()).toEqual(['after', 'undelivered']);
  });

  it('round-trips devices with bigint caps', async () => {
    const store = createDexieStore(db);
    const d: DeviceKey = {
      id: 'dev',
      walletId: 'CWALLET',
      contextRuleId: 2,
      publicKey: 'GDEV',
      surface: 'extension',
      label: 'Chrome',
      capPerPeriod: 50_000_000n,
      periodSeconds: 86_400,
      siteBudgetPerDay: 10_000_000n,
      revoked: false,
      createdAt: 5,
    };
    await store.devices.put(d);
    expect(await store.devices.list()).toEqual([d]);
    expect((await db.devices.get('dev'))?.capPerPeriod).toBe('50000000');
  });

  it('upgrade: a device goes to the stored wallet, unless it is older than that wallet', async () => {
    const options = { indexedDB: new IDBFactory(), IDBKeyRange };
    const v1 = new Dexie('penny-upgrade', options);
    v1.version(1).stores({
      receipts: 'id, createdAt, origin, status',
      devices: 'id, surface',
      kv: 'key',
      keys: 'deviceId',
    });
    const old = {
      contextRuleId: 1,
      publicKey: 'GDEV',
      surface: 'web',
      label: 'This browser',
      capPerPeriod: '50000000',
      periodSeconds: 86_400,
      siteBudgetPerDay: '10000000',
      revoked: false,
    };
    await v1.table('kv').put({
      key: 'wallet',
      value: { contractId: 'CNEW', network: 'stellar:testnet', label: 'Me', createdAt: 100 },
    });
    await v1.table('devices').bulkPut([
      { ...old, id: 'a-before', createdAt: 99 },
      { ...old, id: 'b-same-time', createdAt: 100 },
      { ...old, id: 'c-after', createdAt: 101 },
    ]);
    v1.close();
    const devices = await createDexieStore(new PennyDb('penny-upgrade', options)).devices.list();
    expect(devices.map((d) => [d.id, d.walletId])).toEqual([
      ['a-before', undefined],
      ['b-same-time', 'CNEW'],
      ['c-after', 'CNEW'],
    ]);
  });

  it('returns default settings until set, then round-trips them', async () => {
    const store = createDexieStore(db);
    expect(await store.settings.get()).toEqual(DEFAULT_SETTINGS);
    const s = { ...DEFAULT_SETTINGS, autoPayLimit: 2_000_000n };
    await store.settings.set(s);
    expect(await store.settings.get()).toEqual(s);
  });

  it('round-trips the wallet and site rules', async () => {
    const store = createDexieStore(db);
    expect(await store.wallet.get()).toBeUndefined();
    const w = {
      contractId: 'CWALLET',
      network: 'stellar:testnet' as const,
      label: 'Me',
      createdAt: 1,
    };
    await store.wallet.set(w);
    expect(await store.wallet.get()).toEqual(w);

    const rule = {
      origin: 'https://shop.test',
      trusted: true,
      trustedUntil: 9,
      rejectCount: 0,
      updatedAt: 1,
    };
    await store.siteRules.put(rule);
    await store.siteRules.put({ ...rule, origin: 'https://b.test', trusted: false });
    expect(await store.siteRules.get('https://shop.test')).toEqual(rule);
    expect((await store.siteRules.list()).map((r) => r.origin).sort()).toEqual([
      'https://b.test',
      'https://shop.test',
    ]);
  });

  it('rejects corrupted rows instead of returning them', async () => {
    const store = createDexieStore(db);
    await db.kv.put({ key: 'settings', value: { autoPayLimit: 0.1, network: 'stellar:testnet' } });
    await expect(store.settings.get()).rejects.toThrow();
  });
});

describe('dexie key store', () => {
  it('generates a non-extractable Ed25519 key whose signatures verify against its G-address', async () => {
    const keys = createDexieKeyStore(db);
    const { publicKey } = await keys.generate('dev');
    expect(StrKey.isValidEd25519PublicKey(publicKey)).toBe(true);

    const payload = new TextEncoder().encode('auth digest');
    const sig = await keys.sign('dev', payload);
    const row = await db.keys.get('dev');
    expect(row?.keyPair.privateKey.extractable).toBe(false);
    const pub = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(StrKey.decodeEd25519PublicKey(publicKey)),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, pub, new Uint8Array(sig), payload)).toBe(
      true,
    );
  });

  it('refuses to overwrite a key, and fails to sign after removal', async () => {
    const keys = createDexieKeyStore(db);
    await keys.generate('dev');
    await expect(keys.generate('dev')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await keys.remove('dev');
    await expect(keys.sign('dev', new Uint8Array([1]))).rejects.toMatchObject({
      code: 'DEVICE_REVOKED',
    });
  });
});
