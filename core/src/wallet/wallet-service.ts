/**
 * Wallet reads for every surface (balance, devices, cap usage) behind an injected ChainReader, cached 15 s.
 * Admin methods need the passkey, so they are implemented only in the PWA build (WalletAdmin).
 *
 * Roadmap: R3.15 · Req: W1–W3, L1, L3, L4, L5 · Design: ARCHITECTURE.md §6.9
 */
import { Asset } from '@stellar/stellar-sdk';
import { PennyError } from '../errors.js';
import type { Logger } from '../platform.js';
import type { Store } from '../storage/types.js';
import {
  DEFAULTS,
  type Amount,
  type CapUsage,
  type DeviceKey,
  type EpochMs,
  type Surface,
  type WalletRecord,
} from '../types.js';
import {
  capUsageFromPolicy,
  capUsageFromSellers,
  estimateCapUsage,
  type SellerUsageData,
  type SpendingLimitData,
} from './cap-usage.js';

/** The policy's state with the ledger it was read at, so the rolling window needs no second call. */
export type SpendingLimitRead = SpendingLimitData & { ledger: number };

/** The chain reads core needs. Implemented with RPC + the kit; faked in tests. */
export interface ChainReader {
  /** USDC balance of an account or contract, in base units, with the ledger it was read at. */
  usdcBalance(account: string): Promise<{ amount: Amount; ledger: number }>;
  spendingLimitData(contextRuleId: number): Promise<SpendingLimitRead>;
  /** One seller's budget on a rule limited to approved sellers. */
  sellerUsage?: (contextRuleId: number, seller: string) => Promise<SellerUsageData>;
}

export interface WalletReader {
  balance(contractId: string): Promise<Amount>;
  listDevices(contractId: string): Promise<DeviceKey[]>;
  /**
   * What the device spent and has left today. With approved sellers each has its own budget, so `payTo` narrows it
   * to that seller; an address that isn't on the list gets the figures for all of them.
   */
  capUsage(device: DeviceKey, payTo?: string): Promise<CapUsage>;
  /** Drops cached reads, e.g. right after a payment settles. */
  invalidate(): void;
}

/** PWA only: every method needs the passkey. */
export interface WalletAdmin extends WalletReader {
  create(label: string): Promise<WalletRecord>;
  connect(): Promise<WalletRecord>;
  addDevice(input: {
    publicKey: string;
    label: string;
    surface: Surface;
    capPerPeriod: Amount;
    periodSeconds: number;
  }): Promise<DeviceKey>;
  revokeDevice(deviceId: string): Promise<void>;
  setCap(deviceId: string, capPerPeriod: Amount): Promise<void>;
}

export interface WalletReaderDeps {
  chain: ChainReader;
  store: Pick<Store, 'devices' | 'receipts'>;
  now(): EpochMs;
  logger?: Logger;
  cacheMs?: number;
  /** Used only to estimate `resetsAt`; ledger pace varies, so it is an estimate. */
  secondsPerLedger?: number;
}

export function createWalletReader(deps: WalletReaderDeps): WalletReader {
  const cacheMs = deps.cacheMs ?? DEFAULTS.capCacheMs;
  const cache = new Map<string, { at: EpochMs; value: Promise<unknown> }>();

  /** Caches the promise, so concurrent callers share one RPC read; failures are not cached. */
  function cached<T>(key: string, read: () => Promise<T>): Promise<T> {
    const now = deps.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < cacheMs) return hit.value as Promise<T>;
    const value = read();
    cache.set(key, { at: now, value });
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  return {
    invalidate: () => cache.clear(),

    balance(contractId) {
      return cached(`balance:${contractId}`, async () => {
        try {
          return (await deps.chain.usdcBalance(contractId)).amount;
        } catch (e) {
          throw new PennyError('NETWORK_ERROR', 'Could not read the wallet balance', { cause: e });
        }
      });
    },

    async listDevices(contractId) {
      // The local mirror of the on-chain dev:<id> rules, refreshed by the PWA after admin changes.
      return (await deps.store.devices.list()).filter((d) => d.walletId === contractId);
    },

    capUsage(device, payTo) {
      const seller = device.sellers?.find((s) => s.address === payTo)?.address;
      return cached(`cap:${device.id}:${seller ?? ''}`, async () => {
        try {
          if (device.sellers !== undefined) {
            const read = deps.chain.sellerUsage;
            if (read === undefined) throw new Error('no seller policy configured');
            const asked = seller === undefined ? device.sellers.map((s) => s.address) : [seller];
            const sellers = await Promise.all(asked.map((a) => read(device.contextRuleId, a)));
            return capUsageFromSellers({ device, sellers, now: deps.now() });
          }
          const data = await deps.chain.spendingLimitData(device.contextRuleId);
          const input = { device, data, currentLedger: data.ledger, now: deps.now() };
          return capUsageFromPolicy(
            deps.secondsPerLedger === undefined
              ? input
              : { ...input, secondsPerLedger: deps.secondsPerLedger },
          );
        } catch (e) {
          // B9: the chain enforces the cap anyway; show an estimate rather than nothing.
          deps.logger?.warn('cap usage read failed; using local estimate', {
            deviceId: device.id,
            error: e instanceof Error ? e.message : 'unknown',
          });
          const receipts = await deps.store.receipts.list();
          return estimateCapUsage(device, receipts, deps.now(), seller);
        }
      });
    },
  };
}

/** The slice of the SDK's rpc.Server and the kit this adapter uses. */
export interface RpcAndKit {
  rpc: {
    getSACBalance(
      address: string,
      sac: Asset,
      networkPassphrase?: string,
    ): Promise<{ latestLedger: number; balanceEntry?: { amount: string } }>;
  };
  spendingLimit(contextRuleId: number): Promise<SpendingLimitRead>;
}

/**
 * ChainReader on Stellar RPC. The USDC asset is rebuilt from code + issuer only to ask RPC; its derived
 * SAC must equal the configured contract ID, or nothing is read (assets match by contract, D9).
 */
export function rpcChainReader(opts: {
  io: RpcAndKit;
  usdc: { code: string; issuer: string; contract: string };
  networkPassphrase: string;
}): ChainReader {
  const asset = new Asset(opts.usdc.code, opts.usdc.issuer);
  if (asset.contractId(opts.networkPassphrase) !== opts.usdc.contract) {
    throw new PennyError(
      'UNSUPPORTED_ASSET',
      'USDC issuer does not match the configured SAC contract',
    );
  }
  return {
    async usdcBalance(account) {
      const res = await opts.io.rpc.getSACBalance(account, asset, opts.networkPassphrase);
      // No balance entry: the account has never held USDC.
      const raw = res.balanceEntry?.amount ?? '0';
      if (!/^(0|[1-9][0-9]*)$/.test(raw))
        throw new PennyError('NETWORK_ERROR', 'Malformed balance');
      return { amount: BigInt(raw), ledger: res.latestLedger };
    },
    spendingLimitData: (ruleId) => opts.io.spendingLimit(ruleId),
  };
}
