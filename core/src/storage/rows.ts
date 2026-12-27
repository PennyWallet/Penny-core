/**
 * How records are written to storage, shared by every Store (Dexie in browsers, a file in the CLI).
 * Every Amount is stored as AmountStr (D8): bigint never reaches storage. Receipts keep the path only (E18).
 * Rows are validated with zod on the way out: storage is outside data, another version may have written it.
 *
 * Roadmap: R3.14, R8.02 · Req: H1, H3 · Design: ARCHITECTURE.md §7.2
 */
import { z } from 'zod';
import { PennyError } from '../errors.js';
import { parseAmount, serializeAmount } from '../money/amount.js';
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

// ------------------------------------------------------------------ stored shapes (AmountStr, no bigint)

const amountStr = z.string().regex(/^(0|[1-9][0-9]*)$/);
export const RECEIPT_STATUSES = [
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
export type StoredReceipt = z.infer<typeof storedReceipt>;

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
  sellers: z.array(z.object({ address: z.string(), name: z.string() })).optional(),
  revoked: z.boolean(),
  createdAt: z.number(),
});
export type StoredDevice = z.infer<typeof storedDevice>;

export const storedWallet = z.object({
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

/** Reads and writes one record of each kind. `toRow` output is plain JSON. */
export const storeRows = {
  receipt: { toRow: receiptToRow, fromRow: rowToReceipt },
  device: { toRow: deviceToRow, fromRow: rowToDevice },
  wallet: {
    toRow: (w: WalletRecord) => compact(storedWallet.parse(w)),
    fromRow: (v: unknown) => compact(storedWallet.parse(v)) as WalletRecord,
  },
  siteRule: {
    toRow: (r: SiteRule) => compact(storedSiteRule.parse(r)),
    fromRow: (v: unknown) => compact(storedSiteRule.parse(v)) as SiteRule,
  },
  settings: {
    toRow: (s: Settings) => ({
      network: s.network,
      autoPayLimit: serializeAmount(s.autoPayLimit),
      defaultSiteBudgetPerDay: serializeAmount(s.defaultSiteBudgetPerDay),
    }),
    fromRow(v: unknown): Settings {
      const s = storedSettings.parse(v);
      return {
        network: s.network,
        autoPayLimit: parseAmount(s.autoPayLimit, NO_CEILING),
        defaultSiteBudgetPerDay: parseAmount(s.defaultSiteBudgetPerDay, NO_CEILING),
      };
    },
  },
};
