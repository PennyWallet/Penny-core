/**
 * ChainIo over Soroban RPC alone (no indexer, no Horizon): USDC balance, the spending-limit policy's state for
 * a device rule, and receipt lookups by tx hash. Read-only calls are simulations from a fixed, unfunded source
 * account, as smart-account-kit does; nothing here signs or pays.
 *
 * Roadmap: R5.05 · Design: ARCHITECTURE.md §6.1, §6.4
 */
import {
  Account,
  Address,
  Contract,
  Keypair,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { z } from 'zod';
import type { PennyConfig } from '../config/schema.js';
import { TESTNET_PASSPHRASE } from '../config/networks.js';
import { PennyError } from '../errors.js';
import type { RuleReader } from '../pairing/pairing.js';
import type { ChainIo } from '../penny.js';
import { rpcLedgerClock } from '../signing/expiry.js';
import type { SpendingLimitData } from './cap-usage.js';
import { rpcChainReader } from './wallet-service.js';

/** Simulation source: any valid account ID works, it is never loaded or charged. */
const READ_SOURCE = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(7)).publicKey();

const spendingLimitSchema = z.object({
  spending_limit: z.bigint(),
  period_ledgers: z.number().int().nonnegative(),
  cached_total_spent: z.bigint(),
  spending_history: z.array(
    z.object({ amount: z.bigint(), ledger_sequence: z.number().int().nonnegative() }),
  ),
});

/** Parses the policy getter's native result; anything else is a chain error, not a zero. */
export function parseSpendingLimitData(native: unknown): SpendingLimitData {
  const parsed = spendingLimitSchema.safeParse(native);
  if (!parsed.success) throw new PennyError('NETWORK_ERROR', 'Unexpected spending-limit data');
  return parsed.data;
}

export interface RpcChainOptions {
  /** The wallet the policy reads are for (it can change after onboarding). */
  walletContractId(): Promise<string | undefined>;
  /** Pairing reads (R5.07) plug in here; until then they fail loudly. */
  rules?: RuleReader;
  server?: rpc.Server;
}

export function rpcChainIo(config: PennyConfig, opts: RpcChainOptions): ChainIo {
  const server = opts.server ?? new rpc.Server(config.rpcUrl);

  async function spendingLimit(contextRuleId: number): Promise<SpendingLimitData> {
    const wallet = await opts.walletContractId();
    if (wallet === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
    const tx = new TransactionBuilder(new Account(READ_SOURCE, '0'), {
      fee: '100',
      networkPassphrase: TESTNET_PASSPHRASE,
    })
      .addOperation(
        new Contract(config.spendingLimitPolicy).call(
          'get_spending_limit_data',
          xdr.ScVal.scvU32(contextRuleId),
          new Address(wallet).toScVal(),
        ),
      )
      .setTimeout(30)
      .build();
    let sim: rpc.Api.SimulateTransactionResponse;
    try {
      sim = await server.simulateTransaction(tx);
    } catch (e) {
      throw new PennyError('NETWORK_ERROR', 'Could not reach Stellar RPC', { cause: e });
    }
    if (rpc.Api.isSimulationError(sim) || sim.result === undefined) {
      throw new PennyError('NETWORK_ERROR', 'Could not read the spending limit');
    }
    return parseSpendingLimitData(scValToNative(sim.result.retval));
  }

  return {
    reader: rpcChainReader({
      io: { rpc: server, spendingLimit },
      usdc: { code: 'USDC', issuer: config.usdcIssuer, contract: config.usdcSac },
      networkPassphrase: TESTNET_PASSPHRASE,
    }),
    rules: opts.rules ?? {
      getRule: () =>
        Promise.reject(new PennyError('NOT_IMPLEMENTED', 'Rule reads arrive with R5.07')),
    },
    clock: rpcLedgerClock(server),
    async lookup(receipt) {
      // Without a hash there is no RPC-only way to find the payment yet; stay "unknown", never guess "failed".
      if (receipt.txHash === undefined) return { status: 'pending' };
      const tx = await server.getTransaction(receipt.txHash);
      if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { status: 'settled', txHash: receipt.txHash };
      }
      if (tx.status === rpc.Api.GetTransactionStatus.FAILED) return { status: 'failed' };
      return { status: 'pending' };
    },
  };
}
