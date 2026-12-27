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
import type { OnChainLimit, OnChainRule, RuleReader } from '../pairing/pairing.js';
import type { OnChainSellers } from '../pairing/sellers.js';
import type { ChainIo } from '../penny.js';
import { rpcLedgerClock } from '../signing/expiry.js';
import type { SellerUsageData, SpendingLimitData } from './cap-usage.js';
import { findPayment } from './find-payment.js';
import { rpcChainReader, type SpendingLimitRead } from './wallet-service.js';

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

const sellersSchema = z.object({
  default_limit: z.bigint(),
  period_ledgers: z.number().int().nonnegative(),
  sellers: z.record(z.string(), z.bigint()),
});

/** Our seller policy's `get_config` result; anything else is a chain error, never an empty list. */
export function parseSellers(native: unknown): OnChainSellers {
  const r = sellersSchema.safeParse(native);
  if (!r.success) throw new PennyError('NETWORK_ERROR', 'Unexpected seller list from the chain');
  return {
    defaultLimit: r.data.default_limit,
    periodLedgers: r.data.period_ledgers,
    budgets: new Map(Object.entries(r.data.sellers)),
  };
}

const sellerUsageSchema = z.object({ limit: z.bigint(), spent: z.bigint() });

/** Our seller policy's `get_usage` result; anything else is a chain error, never "nothing spent". */
export function parseSellerUsage(native: unknown): SellerUsageData {
  const r = sellerUsageSchema.safeParse(native);
  if (!r.success) throw new PennyError('NETWORK_ERROR', 'Unexpected seller budget from the chain');
  return r.data;
}

export interface RpcChainOptions {
  /** The wallet the policy reads are for (it can change after onboarding). */
  walletContractId(): Promise<string | undefined>;
  /** Replaces the built-in rule and limit reads, for tests. */
  rules?: RuleReader;
  server?: rpc.Server;
}

/** A rule with its on-chain name, e.g. `dev:web-1a2b3c`. */
export type NamedRule = OnChainRule & { name: string };

/** listRules reads this many rule IDs at a time, and gives up at MAX_RULE_ID (rules ever made, not live ones). */
const RULE_SCAN_BATCH = 8;
const MAX_RULE_ID = 400;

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
  name: z.string(),
  context_type: tagged,
  signers: z.array(tagged),
  policies: z.array(z.string()),
});

/**
 * A context rule as `scValToNative` gives it (Soroban enums are `[tag, ...values]`), in the shape
 * `verifyPairing` checks. Anything unexpected is a network error, never a pass.
 */
export function parseContextRule(native: unknown): NamedRule {
  const r = contextRuleSchema.safeParse(native);
  if (!r.success) throw new PennyError('NETWORK_ERROR', 'Unexpected context rule from the chain');
  // Bytes arrive as Buffers, which are Uint8Arrays: verifyPairing's byte check works on them as is.
  return r.data;
}

export function rpcChainIo(config: PennyConfig, opts: RpcChainOptions): ChainIo {
  const server = opts.server ?? new rpc.Server(config.rpcUrl);

  /** A read-only contract call, by simulation (never submitted). A contract error comes back as its text. */
  async function read(
    op: xdr.Operation,
    what: string,
  ): Promise<{ value: unknown; ledger: number } | string> {
    const tx = new TransactionBuilder(new Account(READ_SOURCE, '0'), {
      fee: '100',
      networkPassphrase: TESTNET_PASSPHRASE,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();
    let sim: rpc.Api.SimulateTransactionResponse;
    try {
      sim = await server.simulateTransaction(tx);
    } catch (e) {
      throw new PennyError('NETWORK_ERROR', 'Could not reach Stellar RPC', { cause: e });
    }
    if (rpc.Api.isSimulationError(sim)) return sim.error;
    if (sim.result === undefined) throw new PennyError('NETWORK_ERROR', `Could not read ${what}`);
    return { value: scValToNative(sim.result.retval), ledger: sim.latestLedger };
  }

  async function savedWallet(): Promise<string> {
    const wallet = await opts.walletContractId();
    if (wallet === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
    return wallet;
  }

  const spendingLimit = async (contextRuleId: number): Promise<SpendingLimitRead> =>
    spendingLimitOf(await savedWallet(), contextRuleId);

  async function sellerUsage(contextRuleId: number, seller: string): Promise<SellerUsageData> {
    if (config.siteBudgetPolicy === undefined)
      throw new PennyError('INVALID_REQUEST', 'Approved sellers are not set up here');
    const answer = await read(
      new Contract(config.siteBudgetPolicy).call(
        'get_usage',
        new Address(await savedWallet()).toScVal(),
        xdr.ScVal.scvU32(contextRuleId),
        new Address(seller).toScVal(),
      ),
      "the seller's budget",
    );
    if (typeof answer === 'string')
      throw new PennyError('NETWORK_ERROR', "Could not read the seller's budget");
    return parseSellerUsage(answer.value);
  }

  async function spendingLimitOf(
    wallet: string,
    contextRuleId: number,
  ): Promise<SpendingLimitRead> {
    const answer = await read(
      new Contract(config.spendingLimitPolicy).call(
        'get_spending_limit_data',
        xdr.ScVal.scvU32(contextRuleId),
        new Address(wallet).toScVal(),
      ),
      'the spending limit',
    );
    if (typeof answer === 'string')
      throw new PennyError('NETWORK_ERROR', 'Could not read the spending limit');
    // Without a real ledger number no past payment would count as recent, and the room left would look too big.
    if (!Number.isInteger(answer.ledger) || answer.ledger <= 0)
      throw new PennyError('NETWORK_ERROR', 'Could not read the current ledger');
    return { ...parseSpendingLimitData(answer.value), ledger: answer.ledger };
  }

  /** For a wallet that isn't saved yet: pairing checks the limit first. */
  async function getLimit(contractId: string, ruleId: number): Promise<OnChainLimit> {
    const data = await spendingLimitOf(contractId, ruleId);
    return { amount: data.spending_limit, periodLedgers: data.period_ledgers };
  }

  async function getSellers(contractId: string, ruleId: number): Promise<OnChainSellers> {
    if (config.siteBudgetPolicy === undefined)
      throw new PennyError('INVALID_REQUEST', 'Approved sellers are not set up here');
    const answer = await read(
      new Contract(config.siteBudgetPolicy).call(
        'get_config',
        new Address(contractId).toScVal(),
        xdr.ScVal.scvU32(ruleId),
      ),
      'the approved sellers',
    );
    if (typeof answer === 'string')
      throw new PennyError('NETWORK_ERROR', 'Could not read the approved sellers');
    return parseSellers(answer.value);
  }

  async function getRule(contractId: string, ruleId: number): Promise<NamedRule | undefined> {
    const answer = await read(
      new Contract(contractId).call('get_context_rule', xdr.ScVal.scvU32(ruleId)),
      'the rule',
    );
    if (typeof answer !== 'string') return parseContextRule(answer.value);
    // The account's ContextRuleNotFound (seen on testnet for removed and never-made rules): no such rule.
    if (RULE_NOT_FOUND.test(answer)) return undefined;
    throw new PennyError('NETWORK_ERROR', 'Could not read the rule');
  }

  /**
   * The contract counts the rules it has now, not those ever made, and IDs are never reused: after a removal the
   * live IDs run past the count (testnet, 2026-12-24: count 3, IDs 2, 3, 4). So look until all are found. A
   * short list would hide a key that can still spend, so that is an error, never an answer.
   */
  async function listRules(contractId: string): Promise<NamedRule[]> {
    const answer = await read(
      new Contract(contractId).call('get_context_rules_count'),
      'the rules',
    );
    const count = z
      .number()
      .int()
      .nonnegative()
      .safeParse(typeof answer === 'string' ? undefined : answer.value);
    if (!count.success) throw new PennyError('NETWORK_ERROR', 'Could not read the rules');
    const found: NamedRule[] = [];
    for (let from = 0; found.length < count.data; from += RULE_SCAN_BATCH) {
      if (from >= MAX_RULE_ID)
        throw new PennyError('NETWORK_ERROR', "Could not read all of the wallet's rules");
      const batch = await Promise.all(
        Array.from({ length: RULE_SCAN_BATCH }, (_, i) => getRule(contractId, from + i)),
      );
      found.push(...batch.filter((r) => r !== undefined));
    }
    return found;
  }

  return {
    reader: {
      ...rpcChainReader({
        io: { rpc: server, spendingLimit },
        usdc: { code: 'USDC', issuer: config.usdcIssuer, contract: config.usdcSac },
        networkPassphrase: TESTNET_PASSPHRASE,
      }),
      sellerUsage,
    },
    rules: opts.rules ?? { getRule, getLimit, getSellers },
    listRules,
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
