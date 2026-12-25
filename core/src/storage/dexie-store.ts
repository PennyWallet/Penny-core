/**
 * Browser Store on Dexie (ARCHITECTURE.md §7.2): tables receipts, devices, kv, keys.
 * What a row looks like, and its checks, are in rows.ts.
 *
 * Roadmap: R3.14 · Req: H1, H3 · Design: ARCHITECTURE.md §7.2
 */
import { StrKey } from '@stellar/stellar-sdk';
import { Dexie, type DexieOptions, type Table } from 'dexie';
import { PennyError } from '../errors.js';
import { IN_FLIGHT_STATUSES, isFinal } from '../receipts/receipts.js';
import {
  DEFAULT_SETTINGS,
  RECEIPT_STATUSES,
  storedWallet,
  storeRows,
  type StoredDevice,
  type StoredReceipt,
} from './rows.js';
import type { KeyStore, Store } from './types.js';

interface KvRow {
  key: string;
  value: unknown;
}
/** Spelled out: `CryptoKeyPair` exists only in the DOM/WebWorker libs, and core also compiles under Node. */
interface DeviceKeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}
function isKeyPair(v: unknown): v is DeviceKeyPair {
  return typeof v === 'object' && v !== null && 'privateKey' in v && 'publicKey' in v;
}
interface KeyRow {
  deviceId: string;
  /** Non-extractable: the private key can sign but can never be read out. */
  keyPair: DeviceKeyPair;
  publicKey: string;
}

// ------------------------------------------------------------------ database

export class PennyDb extends Dexie {
  receipts!: Table<StoredReceipt, string>;
  devices!: Table<StoredDevice, string>;
  kv!: Table<KvRow, string>;
  keys!: Table<KeyRow, string>;

  constructor(name: string, options?: DexieOptions) {
    super(name, options);
    this.version(1).stores({
      receipts: 'id, createdAt, origin, status',
      devices: 'id, surface',
      kv: 'key',
      keys: 'deviceId',
    });
    // v2: devices name their wallet (D31). A wallet's devices are always added after the wallet record, so an
    // older device belongs to a wallet used before it: left without an owner rather than given a wrong one.
    this.version(2).upgrade(async (tx) => {
      const row = (await tx.table<KvRow, string>('kv').get('wallet'))?.value;
      const wallet = storedWallet.safeParse(row);
      await tx
        .table<Partial<StoredDevice>, string>('devices')
        .toCollection()
        .modify((d) => {
          if (wallet.success && (d.createdAt ?? 0) >= wallet.data.createdAt)
            d.walletId = wallet.data.contractId;
        });
    });
  }
}

const SITE_PREFIX = 'site:';

export function createDexieStore(db: PennyDb): Store {
  const kvGet = async (key: string): Promise<unknown> => (await db.kv.get(key))?.value;
  const kvPut = async (key: string, value: unknown): Promise<void> => {
    await db.kv.put({ key, value });
  };

  return {
    receipts: {
      async put(receipt) {
        await db.receipts.put(storeRows.receipt.toRow(receipt));
      },
      async get(id) {
        const row = await db.receipts.get(id);
        return row === undefined ? undefined : storeRows.receipt.fromRow(row);
      },
      async list(opts = {}) {
        const rows =
          opts.origin === undefined
            ? await db.receipts.orderBy('createdAt').reverse().toArray()
            : (await db.receipts.where('origin').equals(opts.origin).toArray()).sort(
                (a, b) => b.createdAt - a.createdAt,
              );
        return rows.slice(0, opts.limit ?? rows.length).map(storeRows.receipt.fromRow);
      },
      async inFlight() {
        const rows = await db.receipts
          .where('status')
          .anyOf([...IN_FLIGHT_STATUSES])
          .toArray();
        return rows.sort((a, b) => a.createdAt - b.createdAt).map(storeRows.receipt.fromRow);
      },
      async clearHistory(before = Infinity) {
        // E18: only finished payments. In-flight receipts hold signed payloads still needed to reconcile.
        await db.receipts
          .where('status')
          .anyOf(RECEIPT_STATUSES.filter(isFinal))
          .and((r) => r.status === 'failed' || r.createdAt <= before)
          .delete();
      },
    },
    devices: {
      async put(device) {
        await db.devices.put(storeRows.device.toRow(device));
      },
      async list() {
        return (await db.devices.toArray()).map(storeRows.device.fromRow);
      },
    },
    wallet: {
      async get() {
        const v = await kvGet('wallet');
        return v === undefined ? undefined : storeRows.wallet.fromRow(v);
      },
      async set(w) {
        await kvPut('wallet', storeRows.wallet.toRow(w));
      },
    },
    settings: {
      async get() {
        const v = await kvGet('settings');
        return v === undefined ? { ...DEFAULT_SETTINGS } : storeRows.settings.fromRow(v);
      },
      async set(s) {
        await kvPut('settings', storeRows.settings.toRow(s));
      },
    },
    siteRules: {
      async get(origin) {
        const v = await kvGet(SITE_PREFIX + origin);
        return v === undefined ? undefined : storeRows.siteRule.fromRow(v);
      },
      async put(rule) {
        await kvPut(SITE_PREFIX + rule.origin, storeRows.siteRule.toRow(rule));
      },
      async list() {
        const rows = await db.kv.where('key').startsWith(SITE_PREFIX).toArray();
        return rows.map((r) => storeRows.siteRule.fromRow(r.value));
      },
    },
  };
}

/**
 * Device keys as non-extractable WebCrypto Ed25519 keys in the `keys` table (spike V6). The private key
 * can sign but never be exported, logged or sent anywhere.
 */
export function createDexieKeyStore(db: PennyDb, subtle: SubtleCrypto = crypto.subtle): KeyStore {
  return {
    async generate(deviceId) {
      if (await db.keys.get(deviceId)) {
        throw new PennyError('INVALID_REQUEST', `A key already exists for device ${deviceId}`);
      }
      const generated: unknown = await subtle.generateKey({ name: 'Ed25519' }, false, [
        'sign',
        'verify',
      ]);
      if (!isKeyPair(generated)) {
        throw new PennyError('SIGNING_FAILED', 'WebCrypto did not return an Ed25519 key pair');
      }
      const keyPair = generated;
      const raw = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey));
      const publicKey = StrKey.encodeEd25519PublicKey(raw);
      await db.keys.put({ deviceId, keyPair, publicKey });
      return { publicKey };
    },
    async sign(deviceId, payload) {
      const row = await db.keys.get(deviceId);
      if (!row) throw new PennyError('DEVICE_REVOKED', `No key for device ${deviceId}`);
      return new Uint8Array(
        await subtle.sign({ name: 'Ed25519' }, row.keyPair.privateKey, new Uint8Array(payload)),
      );
    },
    async remove(deviceId) {
      await db.keys.delete(deviceId);
    },
  };
}
