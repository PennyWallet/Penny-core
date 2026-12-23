/**
 * ChainIo over Soroban RPC alone (no indexer, no Horizon): USDC balance, the spending-limit policy's state for
 * a device rule, and receipt lookups by tx hash or signature nonce. Read-only calls are simulations from a fixed, unfunded source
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
import type { OnChainRule, RuleReader } from '../pairing/pairing.js';
import type { ChainIo } from '../penny.js';
import { rpcLedgerClock } from '../signing/expiry.js';
import type { SpendingLimitData } from './cap-usage.js';
import { findPayment } from './find-payment.js';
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
  /** Replaces the built-in `get_context_rule` read, for tests. */
  rules?: RuleReader;
  server?: rpc.Server;
}

const RULE_NOT_FOUND = /Error\(Contract, #3000\)/;

const tagged = z
  .array(z.unknown())
  .min(1)
  .transform((a, ctx) => {
    if (typeof a[0] !== 'string') {
      ctx.addIssue({ code: 'custom', message: 'enum tag must be a string' });
      return z.NEVER;
    }
    return { tag: a[0], values: a.slice(1) };
  });

const contextRuleSchema = z.object({
  id: z.number().int().nonnegative(),
  context_type: tagged,
  signers: z.array(tagged),
  policies: z.array(z.string()),
});

/**
 * A context rule as `scValToNative` gives it (Soroban enums are `[tag, ...values]`), in the shape
 * `verifyPairing` checks. Anything unexpected is a network error, never a pass.
 */
export function parseContextRule(native: unknown): OnChainRule {
  const r = contextRuleSchema.safeParse(native);
  if (!r.success) throw new PennyError('NETWORK_ERROR', 'Unexpected context rule from the chain');
  // Bytes arrive as Buffers, which are Uint8Arrays: verifyPairing's byte check works on them as is.
  return r.data;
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

  /** `get_context_rule` on the smart account, by simulation (read-only, never submitted). */
  async function getRule(contractId: string, ruleId: number): Promise<OnChainRule | undefined> {
    const tx = new TransactionBuilder(new Account(READ_SOURCE, '0'), {
      fee: '100',
      networkPassphrase: TESTNET_PASSPHRASE,
    })
      .addOperation(new Contract(contractId).call('get_context_rule', xdr.ScVal.scvU32(ruleId)))
      .setTimeout(30)
      .build();
    let sim: rpc.Api.SimulateTransactionResponse;
    try {
      sim = await server.simulateTransaction(tx);
    } catch (e) {
      throw new PennyError('NETWORK_ERROR', 'Could not reach Stellar RPC', { cause: e });
    }
    if (rpc.Api.isSimulationError(sim)) {
      // The account's ContextRuleNotFound (seen on testnet for removed and never-made rules): no such rule.
      if (RULE_NOT_FOUND.test(sim.error)) return undefined;
      throw new PennyError('NETWORK_ERROR', 'Could not read the rule');
    }
    if (sim.result === undefined) throw new PennyError('NETWORK_ERROR', 'Could not read the rule');
    return parseContextRule(scValToNative(sim.result.retval));
  }

  return {
    reader: rpcChainReader({
      io: { rpc: server, spendingLimit },
      usdc: { code: 'USDC', issuer: config.usdcIssuer, contract: config.usdcSac },
      networkPassphrase: TESTNET_PASSPHRASE,
    }),
    rules: opts.rules ?? { getRule },
    clock: rpcLedgerClock(server),
    async lookup(receipt) {
      if (receipt.txHash === undefined) return findPayment(server, receipt, TESTNET_PASSPHRASE);
      const tx = await server.getTransaction(receipt.txHash);
      if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { status: 'settled', txHash: receipt.txHash };
      }
      if (tx.status === rpc.Api.GetTransactionStatus.FAILED) return { status: 'failed' };
      // Not under that hash: it may be too new, never sent, or sent as another transaction.
      return findPayment(server, receipt, TESTNET_PASSPHRASE);
    },
  };
}
