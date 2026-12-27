import { nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../config/schema.js';
import { PennyError } from '../errors.js';
import type { Receipt } from '../types.js';
import {
  parseContextRule,
  parseSellers,
  parseSellerUsage,
  parseSpendingLimitData,
  rpcChainIo,
} from './rpc-chain.js';

const config = parseConfig({
  NETWORK: 'stellar:testnet',
  RPC_URL: 'https://soroban-testnet.stellar.org',
  HORIZON_URL: 'https://horizon-testnet.stellar.org',
  INDEXER_URL: 'https://testnet.mercurydata.app/rest/smart-account-indexer',
  USDC_SAC: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  ACCOUNT_WASM_HASH: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  WEBAUTHN_VERIFIER: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  ED25519_VERIFIER: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  SPENDING_LIMIT_POLICY: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
  RELAYER_URL: 'http://localhost:8787/relay',
  PWA_ORIGIN: 'http://localhost:5173',
  MERCHANTS_ORIGIN: 'http://localhost:8787',
});
const WALLET = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
/** The policy's SpendingLimitData as the chain returns it (map keys sorted, as Soroban requires). */
const policyRetval = xdr.ScVal.scvMap([
  new xdr.ScMapEntry({ key: sym('cached_total_spent'), val: i128(500_000n) }),
  new xdr.ScMapEntry({ key: sym('period_ledgers'), val: xdr.ScVal.scvU32(17280) }),
  new xdr.ScMapEntry({
    key: sym('spending_history'),
    val: xdr.ScVal.scvVec([
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: sym('amount'), val: i128(500_000n) }),
        new xdr.ScMapEntry({ key: sym('ledger_sequence'), val: xdr.ScVal.scvU32(1234) }),
      ]),
    ]),
  }),
  new xdr.ScMapEntry({ key: sym('spending_limit'), val: i128(50_000_000n) }),
]);

function fakeServer(over: Record<string, unknown> = {}) {
  return {
    simulateTransaction: vi.fn(() =>
      Promise.resolve({ latestLedger: 2000, result: { retval: policyRetval, auth: [] } }),
    ),
    getTransaction: vi.fn(() =>
      Promise.resolve({ status: rpc.Api.GetTransactionStatus.NOT_FOUND }),
    ),
    getLatestLedger: () => Promise.resolve({ sequence: 2000 }),
    getSACBalance: () =>
      Promise.resolve({ latestLedger: 2000, balanceEntry: { amount: '20000000' } }),
    ...over,
  } as unknown as rpc.Server;
}

describe('parseSpendingLimitData', () => {
  it('accepts the policy shape and rejects anything else', () => {
    const ok = {
      spending_limit: 1n,
      period_ledgers: 17280,
      cached_total_spent: 0n,
      spending_history: [],
    };
    expect(parseSpendingLimitData(ok)).toEqual(ok);
    for (const bad of [
      null,
      {},
      { ...ok, spending_limit: 1 },
      { ...ok, spending_history: [{ amount: 1n }] },
    ]) {
      expect(() => parseSpendingLimitData(bad)).toThrow(PennyError);
    }
  });
});

describe('parseSellers', () => {
  it('accepts the policy shape and rejects anything else', () => {
    const ok = { default_limit: 0n, period_ledgers: 17280, sellers: { GA: 5n } };
    expect(parseSellers(ok)).toEqual({
      defaultLimit: 0n,
      periodLedgers: 17280,
      budgets: new Map([['GA', 5n]]),
    });
    for (const bad of [null, {}, { ...ok, sellers: { GA: 5 } }, { ...ok, sellers: undefined }])
      expect(() => parseSellers(bad)).toThrow(PennyError);
  });
});

describe('parseSellerUsage', () => {
  it('accepts the policy shape and rejects anything else, never reading it as nothing spent', () => {
    expect(parseSellerUsage({ limit: 5n, spent: 2n })).toEqual({ limit: 5n, spent: 2n });
    for (const bad of [null, {}, { limit: 5n }, { limit: 5, spent: 2 }, { limit: '5', spent: 2n }])
      expect(() => parseSellerUsage(bad)).toThrow(PennyError);
  });
});

describe('rpcChainIo', () => {
  it('reads and decodes the policy state for the stored wallet', async () => {
    const server = fakeServer();
    const io = rpcChainIo(config, { walletContractId: () => Promise.resolve(WALLET), server });
    expect(await io.reader.spendingLimitData(3)).toEqual({
      cached_total_spent: 500_000n,
      period_ledgers: 17280,
      spending_history: [{ amount: 500_000n, ledger_sequence: 1234 }],
      spending_limit: 50_000_000n,
      ledger: 2000,
    });
    expect(server.simulateTransaction).toHaveBeenCalledTimes(1);
  });

  it('reads the limit of a wallet that is not saved yet, as pairing needs', async () => {
    const server = fakeServer();
    const io = rpcChainIo(config, { walletContractId: () => Promise.resolve(undefined), server });
    expect(await io.rules.getLimit?.(WALLET, 3)).toEqual({
      amount: 50_000_000n,
      periodLedgers: 17280,
    });
  });

  it('needs no separate ledger call, and refuses an answer without a ledger number', async () => {
    const getLatestLedger = vi.fn();
    const read = (over: Record<string, unknown>) =>
      rpcChainIo(config, {
        walletContractId: () => Promise.resolve(WALLET),
        server: fakeServer(over),
      }).reader.spendingLimitData(3);
    expect((await read({ getLatestLedger })).ledger).toBe(2000);
    expect(getLatestLedger).not.toHaveBeenCalled();
    const result = { retval: policyRetval, auth: [] };
    await expect(
      read({ simulateTransaction: () => Promise.resolve({ result }) }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('a simulation error or a missing wallet is an error, never a zero', async () => {
    const failing = rpcChainIo(config, {
      walletContractId: () => Promise.resolve(WALLET),
      server: fakeServer({
        simulateTransaction: () => Promise.resolve({ error: 'boom', events: [] }),
      }),
    });
    await expect(failing.reader.spendingLimitData(3)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    const noWallet = rpcChainIo(config, {
      walletContractId: () => Promise.resolve(undefined),
      server: fakeServer(),
    });
    await expect(noWallet.reader.spendingLimitData(3)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });

  it('reads the USDC balance', async () => {
    const io = rpcChainIo(config, {
      walletContractId: () => Promise.resolve(WALLET),
      server: fakeServer(),
    });
    expect(await io.reader.usdcBalance(WALLET)).toEqual({ amount: 20_000_000n, ledger: 2000 });
  });

  describe('lookup', () => {
    const receipt = (txHash?: string) =>
      ({ id: 'r1', ...(txHash === undefined ? {} : { txHash }) }) as Receipt;
    const io = (status: rpc.Api.GetTransactionStatus) =>
      rpcChainIo(config, {
        walletContractId: () => Promise.resolve(WALLET),
        server: fakeServer({ getTransaction: () => Promise.resolve({ status }) }),
      });

    it('maps the transaction status; no hash and no signed payment stays pending', async () => {
      const h = 'b'.repeat(64);
      expect(await io(rpc.Api.GetTransactionStatus.SUCCESS).lookup(receipt(h))).toEqual({
        status: 'settled',
        txHash: h,
      });
      expect(await io(rpc.Api.GetTransactionStatus.FAILED).lookup(receipt(h))).toEqual({
        status: 'failed',
      });
      expect(await io(rpc.Api.GetTransactionStatus.NOT_FOUND).lookup(receipt(h))).toEqual({
        status: 'pending',
      });
      expect(await io(rpc.Api.GetTransactionStatus.SUCCESS).lookup(receipt())).toEqual({
        status: 'pending',
      });
    });
  });
});

describe('listRules', () => {
  const rule = (id: number) =>
    nativeToScVal(
      { context_type: ['Default'], id, name: `rule-${id}`, policies: [], signers: [] },
      { type: { id: ['symbol', 'u32'] } },
    );
  const chain = (live: number[], count = live.length) =>
    rpcChainIo(config, {
      walletContractId: () => Promise.resolve(WALLET),
      server: {
        simulateTransaction: (tx: {
          operations: {
            func: { invokeContract: { functionName: unknown; args: { u32: number }[] } };
          }[];
        }) => {
          const call = tx.operations[0]?.func.invokeContract;
          if (String(call?.functionName) === 'get_context_rules_count')
            return Promise.resolve({
              transactionData: {},
              result: { retval: xdr.ScVal.scvU32(count) },
            });
          const id = call?.args[0]?.u32 ?? -1;
          return Promise.resolve(
            !live.includes(id)
              ? { error: 'HostError: Error(Contract, #3000)' }
              : { transactionData: {}, result: { retval: rule(id) } },
          );
        },
      } as never,
    });

  const ids = async (io: ReturnType<typeof chain>) => (await io.listRules(WALLET)).map((r) => r.id);

  it('finds live rules whose IDs run past the count, as after a removal on testnet', async () => {
    expect(await ids(chain([2, 3, 4]))).toEqual([2, 3, 4]);
    expect(await ids(chain([0, 1]))).toEqual([0, 1]);
    expect(await ids(chain([1, 7, 8, 30]))).toEqual([1, 7, 8, 30]);
    expect(await ids(chain([]))).toEqual([]);
  });

  it('is an error, not a short list, when some rules are not found', async () => {
    await expect(chain([0, 1], 3).listRules(WALLET)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
  });
});

describe('parseContextRule', () => {
  // The shape scValToNative gave for rule 1 of the spike wallet on testnet (2026-12-21).
  const native = {
    context_type: ['CallContract', 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
    id: 1,
    name: 'dev:web',
    policies: ['CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5'],
    policy_ids: [0],
    signer_ids: [1],
    signers: [
      [
        'External',
        'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
        new Uint8Array(32).fill(9),
      ],
    ],
    valid_until: null,
  };

  it('turns Soroban enum arrays into the {tag, values} shape verifyPairing checks', () => {
    const r = parseContextRule(native);
    expect(r.id).toBe(1);
    expect(r.context_type).toEqual({
      tag: 'CallContract',
      values: ['CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
    });
    expect(r.signers[0]?.tag).toBe('External');
    expect(r.signers[0]?.values[1]).toBeInstanceOf(Uint8Array);
    expect(r.policies).toEqual(native.policies);
  });

  it('anything unexpected is a NETWORK_ERROR, never a pass', () => {
    for (const bad of [
      null,
      {},
      { ...native, id: -1 },
      { ...native, signers: [[]] },
      { ...native, context_type: [7, 'x'] },
      { ...native, policies: [1] },
    ]) {
      expect(() => parseContextRule(bad)).toThrow(PennyError);
    }
  });
});
