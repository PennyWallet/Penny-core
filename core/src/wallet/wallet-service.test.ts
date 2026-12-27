/**
 * WalletReader with a fake chain: 15 s cache, shared in-flight reads, failure fallback, and the RPC adapter's
 * asset check by SAC contract ID.
 *
 * Roadmap: R3.15
 */
import { Asset } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { TESTNET_PASSPHRASE, TESTNET_USDC } from '../config/networks.js';
import type { Receipt } from '../types.js';
import { DEVICE } from '../../test/devices.js';
import {
  createWalletReader,
  rpcChainReader,
  type ChainReader,
  type SpendingLimitRead,
} from './wallet-service.js';

function fakeChain(over: Partial<ChainReader> = {}) {
  const calls = { balance: 0, limit: 0 };
  const chain: ChainReader = {
    usdcBalance: () => (calls.balance++, Promise.resolve({ amount: 7_000_000n, ledger: 1 })),
    spendingLimitData: (): Promise<SpendingLimitRead> => (
      calls.limit++,
      Promise.resolve({
        spending_limit: 50_000_000n,
        period_ledgers: 17_280,
        spending_history: [{ amount: 1_000_000n, ledger_sequence: 990 }],
        cached_total_spent: 1_000_000n,
        ledger: 1000,
      })
    ),
    ...over,
  };
  return { chain, calls };
}

function reader(chain: ChainReader, receipts: Receipt[] = []) {
  let now = 1_000_000;
  const r = createWalletReader({
    chain,
    store: {
      devices: { put: () => Promise.resolve(), list: () => Promise.resolve([DEVICE]) },
      receipts: {
        list: () => Promise.resolve(receipts),
      } as never,
    },
    now: () => now,
  });
  return { r, tick: (ms: number) => (now += ms) };
}

describe('wallet reader', () => {
  it('reads balance and cap usage from the chain and caches them for 15 s', async () => {
    const { chain, calls } = fakeChain();
    const { r, tick } = reader(chain);
    expect(await r.balance('CWALLET')).toBe(7_000_000n);
    expect(await r.capUsage(DEVICE)).toMatchObject({ remaining: 49_000_000n, estimated: false });
    tick(14_999);
    await r.balance('CWALLET');
    await r.capUsage(DEVICE);
    expect(calls).toEqual({ balance: 1, limit: 1 });
    tick(1);
    await r.balance('CWALLET');
    expect(calls.balance).toBe(2);
    r.invalidate();
    await r.capUsage(DEVICE);
    expect(calls.limit).toBe(2);
  });

  it('counts the rolling window at the ledger the policy was read at', async () => {
    const at = async (ledger: number) => {
      const { chain } = fakeChain();
      const data = { ...(await chain.spendingLimitData(1)), ledger };
      const { r } = reader({ ...chain, spendingLimitData: () => Promise.resolve(data) });
      return (await r.capUsage(DEVICE)).spent;
    };
    expect(await at(990 + 17_280)).toBe(1_000_000n);
    expect(await at(990 + 17_280 + 1)).toBe(0n);
  });

  it('shares one read between concurrent callers', async () => {
    const { chain, calls } = fakeChain();
    const { r } = reader(chain);
    await Promise.all([r.balance('C'), r.balance('C'), r.balance('C')]);
    expect(calls.balance).toBe(1);
  });

  it('falls back to an estimate from local receipts when the policy read fails (B9)', async () => {
    const { chain } = fakeChain({ spendingLimitData: () => Promise.reject(new Error('rpc down')) });
    const receipts = [
      { id: 'a', status: 'settled', amount: 3n, createdAt: 999_000, deviceId: DEVICE.id },
    ] as unknown as Receipt[];
    const { r } = reader(chain, receipts);
    expect(await r.capUsage(DEVICE)).toMatchObject({ spent: 3n, estimated: true });
  });

  describe('with approved sellers (D48)', () => {
    const [A, B] = ['GSELLERA', 'GSELLERB'];
    const terminal = {
      ...DEVICE,
      capPerPeriod: 10_000_000n,
      sellers: [
        { address: A, name: 'a.test' },
        { address: B, name: 'b.test' },
      ],
    };
    const budgets = { [A]: 4_000_000n, [B]: 0n } as Record<string, bigint>;
    const withSellers = () => {
      const asked: [number, string][] = [];
      const { chain, calls } = fakeChain({
        sellerUsage: (rule, seller) => (
          asked.push([rule, seller]),
          Promise.resolve({ limit: 5_000_000n, spent: budgets[seller] ?? -1n })
        ),
      });
      return { chain, calls, asked };
    };

    it("reads one seller's budget, and never the limit the rule doesn't have", async () => {
      const { chain, calls, asked } = withSellers();
      const { r } = reader(chain);
      expect(await r.capUsage(terminal, A)).toMatchObject({
        spent: 4_000_000n,
        remaining: 1_000_000n,
        estimated: false,
      });
      expect((await r.capUsage(terminal, B)).remaining).toBe(5_000_000n);
      expect(asked).toEqual([
        [DEVICE.contextRuleId, A],
        [DEVICE.contextRuleId, B],
      ]);
      expect(calls.limit).toBe(0);
    });

    it('adds them all up without a seller, or for one that is not on the list', async () => {
      const { chain, asked } = withSellers();
      const { r } = reader(chain);
      for (const payTo of [undefined, 'GSTRANGER'])
        expect(await r.capUsage(terminal, payTo)).toMatchObject({
          spent: 4_000_000n,
          remaining: 6_000_000n,
        });
      // The same figures, so the same cached read.
      expect(asked).toHaveLength(2);
    });

    it("estimates from that seller's receipts and share when the chain can't be read", async () => {
      const { chain } = fakeChain({ sellerUsage: () => Promise.reject(new Error('rpc down')) });
      const receipts = [
        { status: 'settled', amount: 3n, createdAt: 999_000, deviceId: DEVICE.id, payTo: A },
        { status: 'settled', amount: 5n, createdAt: 999_000, deviceId: DEVICE.id, payTo: B },
      ] as unknown as Receipt[];
      const { r } = reader(chain, receipts);
      expect(await r.capUsage(terminal, A)).toMatchObject({
        spent: 3n,
        remaining: 5_000_000n - 3n,
        estimated: true,
      });
      expect(await r.capUsage(terminal)).toMatchObject({
        spent: 8n,
        remaining: 10_000_000n - 8n,
        estimated: true,
      });
    });

    it('is an estimate too when no seller policy is configured', async () => {
      const { r } = reader(fakeChain().chain);
      expect(await r.capUsage(terminal, A)).toMatchObject({ estimated: true });
    });
  });

  it('reports a balance failure as NETWORK_ERROR and does not cache it', async () => {
    let fail = true;
    const { chain } = fakeChain({
      usdcBalance: () =>
        fail ? Promise.reject(new Error('down')) : Promise.resolve({ amount: 1n, ledger: 1 }),
    });
    const { r } = reader(chain);
    await expect(r.balance('C')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    fail = false;
    expect(await r.balance('C')).toBe(1n);
  });

  it("lists one wallet's devices from the local mirror", async () => {
    const { r } = reader(fakeChain().chain);
    expect(await r.listDevices('CWALLET')).toEqual([DEVICE]);
    expect(await r.listDevices('COTHER')).toEqual([]);
  });
});

describe('rpcChainReader', () => {
  const io = (amount?: string) => ({
    rpc: {
      getSACBalance: (_a: string, asset: Asset) => {
        expect(asset.contractId(TESTNET_PASSPHRASE)).toBe(TESTNET_USDC.contract);
        return Promise.resolve(
          amount === undefined
            ? { latestLedger: 5 }
            : { latestLedger: 5, balanceEntry: { amount } },
        );
      },
    },
    spendingLimit: () => Promise.reject(new Error('unused')),
  });
  const opts = { usdc: TESTNET_USDC, networkPassphrase: TESTNET_PASSPHRASE };

  it('reads the USDC SAC balance, zero when there is no entry', async () => {
    expect(await rpcChainReader({ ...opts, io: io('123') }).usdcBalance('C')).toEqual({
      amount: 123n,
      ledger: 5,
    });
    expect((await rpcChainReader({ ...opts, io: io() }).usdcBalance('C')).amount).toBe(0n);
  });

  it('rejects a malformed balance', async () => {
    await expect(rpcChainReader({ ...opts, io: io('1.5') }).usdcBalance('C')).rejects.toMatchObject(
      {
        code: 'NETWORK_ERROR',
      },
    );
  });

  it('refuses an issuer whose SAC is not the configured contract (D9)', () => {
    const fake = {
      ...TESTNET_USDC,
      issuer: 'GAFDJKE6M6WVOE2UGX67EIIYP5HXL7625W5DIYXJTFKX7R4VQIF2YFVX',
    };
    expect(() => rpcChainReader({ ...opts, usdc: fake, io: io() })).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_ASSET' }) as Error,
    );
  });
});
