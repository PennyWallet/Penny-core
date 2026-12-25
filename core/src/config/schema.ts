/**
 * Config for every surface, validated with zod (ARCHITECTURE.md §12). Core reads only PUBLIC values.
 * Secrets (relayer API key, facilitator, faucet and merchant keys) are parsed by apps/merchants alone,
 * so a browser bundle can never receive them through this schema.
 *
 * Roadmap: R3.03 · Design: ARCHITECTURE.md §12 · Keys must match .env.example (tested).
 */
import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';
import { PennyError } from '../errors.js';

const contractId = z
  .string()
  .refine((s) => StrKey.isValidContract(s), 'must be a contract ID (C…)');
const accountId = z
  .string()
  .refine((s) => StrKey.isValidEd25519PublicKey(s), 'must be an account ID (G…)');
const httpUrl = z.url({ protocol: /^https?$/ });
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

export const configSchema = z.object({
  // Testnet only (Constraints.md §3.2): no other value can pass.
  NETWORK: z.literal('stellar:testnet'),
  RPC_URL: httpUrl,
  // Only for @x402/stellar's ledger-time estimate (T26); core's own expiry never depends on it.
  HORIZON_URL: httpUrl,
  // smart-account-kit's indexer: proves which wallet a passkey deployed, so another browser can connect (T27).
  INDEXER_URL: httpUrl,
  USDC_SAC: contractId,
  USDC_ISSUER: accountId,
  ACCOUNT_WASM_HASH: z.string().regex(/^[0-9a-f]{64}$/, 'must be a 64-char hex WASM hash'),
  WEBAUTHN_VERIFIER: contractId,
  ED25519_VERIFIER: contractId,
  SPENDING_LIMIT_POLICY: contractId,
  SITE_BUDGET_POLICY: optional(contractId),
  RELAYER_URL: httpUrl,
  PWA_ORIGIN: httpUrl,
  MERCHANTS_ORIGIN: httpUrl,
  EXTENSION_ID: optional(z.string().regex(/^[a-p]{32}$/, 'must be a Chrome extension ID')),
});

/** Keys in .env.example that core deliberately ignores: merchants-server settings and secrets. */
export const SERVER_ONLY_KEYS = [
  'FACILITATOR_SECRET',
  'FACILITATOR_MAX_FEE_STROOPS',
  'RELAYER_API_KEY',
  'RELAY_SPONSOR_SECRET',
  'FAUCET_SECRET',
  'MERCHANT_ARTICLE_SECRET',
  'MERCHANT_AI_SECRET',
  'MERCHANT_FILES_SECRET',
  'MPP_SECRET_KEY',
] as const;

export interface PennyConfig {
  network: 'stellar:testnet';
  rpcUrl: string;
  horizonUrl: string;
  indexerUrl: string;
  usdcSac: string;
  usdcIssuer: string;
  accountWasmHash: string;
  webauthnVerifier: string;
  ed25519Verifier: string;
  spendingLimitPolicy: string;
  siteBudgetPolicy?: string;
  relayerUrl: string;
  pwaOrigin: string;
  merchantsOrigin: string;
  extensionId?: string;
}

/** Parses an env-like record. Fails with every bad key named, and never echoes a value. */
export function parseConfig(env: Record<string, string | undefined>): PennyConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new PennyError('INVALID_REQUEST', `Invalid Penny config: ${problems}`);
  }
  const e = result.data;
  const config: PennyConfig = {
    network: e.NETWORK,
    rpcUrl: e.RPC_URL,
    horizonUrl: e.HORIZON_URL,
    indexerUrl: e.INDEXER_URL,
    usdcSac: e.USDC_SAC,
    usdcIssuer: e.USDC_ISSUER,
    accountWasmHash: e.ACCOUNT_WASM_HASH,
    webauthnVerifier: e.WEBAUTHN_VERIFIER,
    ed25519Verifier: e.ED25519_VERIFIER,
    spendingLimitPolicy: e.SPENDING_LIMIT_POLICY,
    relayerUrl: e.RELAYER_URL,
    pwaOrigin: e.PWA_ORIGIN,
    merchantsOrigin: e.MERCHANTS_ORIGIN,
  };
  if (e.SITE_BUDGET_POLICY !== undefined) config.siteBudgetPolicy = e.SITE_BUDGET_POLICY;
  if (e.EXTENSION_ID !== undefined) config.extensionId = e.EXTENSION_ID;
  return config;
}
