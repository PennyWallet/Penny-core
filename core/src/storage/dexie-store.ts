/**
 * Browser Store on Dexie (ARCHITECTURE.md §7.2): tables receipts, devices, kv, keys.
 * Every Amount is stored as AmountStr (D8): bigint never reaches IndexedDB. Receipts keep the path only (E18).
 * Rows are validated with zod on the way out: storage is outside data, another version may have written it.
 *
 * Roadmap: R3.14 · Req: H1, H3 · Design: ARCHITECTURE.md §7.2
 */
import { StrKey } from '@stellar/stellar-sdk';
import { Dexie, type DexieOptions, type Table } from 'dexie';
import { z } from 'zod';
import { PennyError } from '../errors.js';
import { parseAmount, serializeAmount } from '../money/amount.js';
import { IN_FLIGHT_STATUSES, isFinal } from '../receipts/receipts.js';
import {
  DEFAULTS,
  type DeviceKey,
  type Receipt,
  type ReceiptStatus,
  type Settings,
  type SiteRule,
  type WalletRecord,
} from '../types.js';
import { TESTNET } from '../config/networks.js';
import type { KeyStore, Store } from './types.js';

// ------------------------------------------------------------------ stored shapes (AmountStr, no bigint)

const amountStr = z.string().regex(/^(0|[1-9][0-9]*)$/);
const RECEIPT_STATUSES = [
  'queued',
  'signing',
  'submitted',
  'settled',
  'paid_not_delivered',
  'failed',
  'unknown',
] as const satisfies readonly ReceiptStatus[];

const storedReceipt = z.object({
  id: z.string(),
  status: z.enum(RECEIPT_STATUSES),
  protocol: z.enum(['x402', 'mpp']),
  origin: z.string(),
  displayDomain: z.string(),
  resourcePath: z.string(),
  asset: z.object({ code: z.string(), contract: z.string() }),
  amount: amountStr,
  payTo: z.string(),
  signed: z
    .object({
      requestId: z.string(),
      authEntriesXdr: z.array(z.string()),
      retryHeaders: z.record(z.string(), z.string()),
      deviceId: z.string(),
      signedAt: z.number(),
      expiresAtLedger: z.number(),
    })
    .optional(),
  txHash: z.string().optional(),
  failureReason: z.string().optional(),
  deviceId: z.string(),
  surface: z.enum(['web', 'extension', 'cli']),
  createdAt: z.number(),
  settledAt: z.number().optional(),
});
type StoredReceipt = z.infer<typeof storedReceipt>;

const storedDevice = z.object({
  id: z.string(),
  walletId: z.string().optional(),
  contextRuleId: z.number(),
  publicKey: z.string(),
  surface: z.enum(['web', 'extension', 'cli']),
  label: z.string(),
  capPerPeriod: amountStr,
  periodSeconds: z.number(),
  siteBudgetPerDay: amountStr,
  revoked: z.boolean(),
  createdAt: z.number(),
});
type StoredDevice = z.infer<typeof storedDevice>;

const storedWallet = z.object({
  contractId: z.string(),
  credentialId: z.string().optional(),
  network: z.literal('stellar:testnet'),
  label: z.string(),
  createdAt: z.number(),
});
const storedSettings = z.object({
  autoPayLimit: amountStr,
  defaultSiteBudgetPerDay: amountStr,
  network: z.literal('stellar:testnet'),
});
const storedSiteRule = z.object({
  origin: z.string(),
  trusted: z.boolean(),
  trustedUntil: z.number().optional(),
  rejectCount: z.number(),
  mutedUntil: z.number().optional(),
  lastAutoPayAt: z.number().optional(),
  updatedAt: z.number(),
});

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

// ------------------------------------------------------------------ conversions

/** Drops undefined optionals so stored rows and exactOptionalPropertyTypes agree. */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

function receiptToRow(r: Receipt): StoredReceipt {
  if (r.resourcePath.includes('?') || r.resourcePath.includes('#')) {
    throw new PennyError('INVALID_REQUEST', 'Receipts store the path only (E18)');
  }
  return compact({ ...r, amount: serializeAmount(r.amount) });
}

function rowToReceipt(raw: unknown): Receipt {
  const row = storedReceipt.parse(raw);
  return compact({ ...row, amount: parseAmount(row.amount, NO_CEILING) }) as Receipt;
}

// Stored amounts are not request amounts: caps and history can exceed the per-request sanity ceiling.
const NO_CEILING = 2n ** 127n;

function deviceToRow(d: DeviceKey): StoredDevice {
  return compact({
    ...d,
    capPerPeriod: serializeAmount(d.capPerPeriod),
    siteBudgetPerDay: serializeAmount(d.siteBudgetPerDay),
  });
}
function rowToDevice(raw: unknown): DeviceKey {
  const row = storedDevice.parse(raw);
  return compact({
    ...row,
    capPerPeriod: parseAmount(row.capPerPeriod, NO_CEILING),
    siteBudgetPerDay: parseAmount(row.siteBudgetPerDay, NO_CEILING),
  }) as DeviceKey;
}

export const DEFAULT_SETTINGS: Settings = {
  autoPayLimit: DEFAULTS.autoPayLimit,
  defaultSiteBudgetPerDay: DEFAULTS.siteBudgetPerDay,
  network: TESTNET,
};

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
        await db.receipts.put(receiptToRow(receipt));
      },
      async get(id) {
        const row = await db.receipts.get(id);
        return row === undefined ? undefined : rowToReceipt(row);
      },
      async list(opts = {}) {
        const rows =
          opts.origin === undefined
            ? await db.receipts.orderBy('createdAt').reverse().toArray()
            : (await db.receipts.where('origin').equals(opts.origin).toArray()).sort(
                (a, b) => b.createdAt - a.createdAt,
              );
        return rows.slice(0, opts.limit ?? rows.length).map(rowToReceipt);
      },
      async inFlight() {
        const rows = await db.receipts
          .where('status')
          .anyOf([...IN_FLIGHT_STATUSES])
          .toArray();
        return rows.sort((a, b) => a.createdAt - b.createdAt).map(rowToReceipt);
      },
      async clearHistory() {
        // E18: only finished payments. In-flight receipts hold signed payloads still needed to reconcile.
        await db.receipts.where('status').anyOf(RECEIPT_STATUSES.filter(isFinal)).delete();
      },
    },
    devices: {
      async put(device) {
        await db.devices.put(deviceToRow(device));
      },
      async list() {
        return (await db.devices.toArray()).map(rowToDevice);
      },
    },
    wallet: {
      async get() {
        const v = await kvGet('wallet');
        return v === undefined ? undefined : (compact(storedWallet.parse(v)) as WalletRecord);
      },
      async set(w) {
        await kvPut('wallet', compact(storedWallet.parse(w)));
      },
    },
    settings: {
      async get() {
        const v = await kvGet('settings');
        if (v === undefined) return { ...DEFAULT_SETTINGS };
        const s = storedSettings.parse(v);
        return {
          network: s.network,
          autoPayLimit: parseAmount(s.autoPayLimit, NO_CEILING),
          defaultSiteBudgetPerDay: parseAmount(s.defaultSiteBudgetPerDay, NO_CEILING),
        };
      },
      async set(s) {
        await kvPut('settings', {
          network: s.network,
          autoPayLimit: serializeAmount(s.autoPayLimit),
          defaultSiteBudgetPerDay: serializeAmount(s.defaultSiteBudgetPerDay),
        });
      },
    },
    siteRules: {
      async get(origin) {
        const v = await kvGet(SITE_PREFIX + origin);
        return v === undefined ? undefined : (compact(storedSiteRule.parse(v)) as SiteRule);
      },
      async put(rule) {
        await kvPut(SITE_PREFIX + rule.origin, compact(storedSiteRule.parse(rule)));
      },
      async list() {
        const rows = await db.kv.where('key').startsWith(SITE_PREFIX).toArray();
        return rows.map((r) => compact(storedSiteRule.parse(r.value)) as SiteRule);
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
