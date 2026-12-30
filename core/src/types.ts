/**
 * Penny data models. Source: ARCHITECTURE.md §7.1 (keep them in sync).
 *
 * Roadmap: R3.01 · Design: ARCHITECTURE.md §7, FLOW.md §4
 * Changing a model also means updating ARCHITECTURE.md §7 and ROADMAP.md.
 *
 * Money rule (Decision.md D8): `Amount` is bigint INSIDE core. Anything crossing a boundary
 * (messages, storage, HTTP, files) uses `AmountStr` via serializeAmount / parseAmount.
 */

// ---------------------------------------------------------------- primitives

export type Network = 'stellar:testnet' | 'stellar:pubnet';
export type Protocol = 'x402' | 'mpp';
export type Surface = 'web' | 'extension' | 'cli';

/** Base units (USDC has 7 decimals on Stellar). Never a float. */
export type Amount = bigint;
/** Decimal string of base units, e.g. "500000" = 0.05 USDC. Used at every boundary. */
export type AmountStr = string;

/** Milliseconds since the Unix epoch. */
export type EpochMs = number;

export interface Asset {
  code: string;
  /** G-address of the issuer. */
  issuer: string;
  /** SAC contract ID (C-address). The identity we match on (Decision.md D9). */
  contract: string;
  decimals: number;
}

// ---------------------------------------------------------------- payment requests

export interface PaymentRequest {
  id: string;
  protocol: Protocol;
  network: Network;
  /** Final URL after redirects. Stored without the query string (E18). */
  resourceUrl: string;
  /** scheme + host of the final URL; the key for site rules. */
  origin: string;
  /** Host name of the final URL, punycode if internationalized (E13). */
  displayDomain: string;
  /** Merchant-provided text. Untrusted: never render as HTML. */
  description?: string;
  asset: Asset;
  amount: Amount;
  /** G… or C…, never the user's own wallet. */
  payTo: string;
  expiresAt?: EpochMs;
  /** Merchant's max timeout, used for signature expiry (≤ 120 s). */
  timeoutSeconds?: number;
  /** Protocol-native requirement/challenge, for the adapter only. */
  raw: unknown;
  createdAt: EpochMs;
}

// ---------------------------------------------------------------- decisions

export type DenyReason =
  | 'wrong_network'
  | 'unsupported_asset'
  | 'expired'
  | 'device_revoked'
  | 'insufficient_funds'
  | 'over_cap'
  | 'site_budget_exceeded'
  | 'site_muted';

/** `price_changed` is never given any more: Penny stops instead of asking again (D50). Kept for older callers. */
export type AskReason = 'untrusted_site' | 'over_autopay' | 'rate_limited' | 'price_changed';

export type Decision =
  { kind: 'auto' } | { kind: 'ask'; reason: AskReason } | { kind: 'deny'; reason: DenyReason };

/** Everything decide() needs. Built by decide/context.ts; decide() itself does no I/O. */
export interface DecisionContext {
  now: EpochMs;
  network: Network;
  supportedAssets: readonly Asset[];
  device: DeviceKey;
  balance: Amount;
  capRemaining: Amount;
  /** Sum of amounts queued or in flight for this device. */
  reserved: Amount;
  site: SiteRule | undefined;
  siteSpentToday: Amount;
  siteDailyBudget: Amount;
  autoPayLimit: Amount;
  /** Minimum gap between automatic payments to one origin (default 10 s). */
  rateLimitMs: number;
}

// ---------------------------------------------------------------- signing and receipts

export interface SignedPayment {
  requestId: string;
  /** Signed Soroban auth entries, base64 XDR. */
  authEntriesXdr: string[];
  /**
   * The exact headers to resend, encoded once by the protocol library at signing time
   * (x402: `PAYMENT-SIGNATURE`, MPP: `Authorization`). Retries reuse them byte for byte and never re-sign (D15).
   */
  retryHeaders: Record<string, string>;
  deviceId: string;
  signedAt: EpochMs;
  expiresAtLedger: number;
}

export type ReceiptStatus =
  'queued' | 'signing' | 'submitted' | 'settled' | 'paid_not_delivered' | 'failed' | 'unknown';

export interface Receipt {
  /** Same as PaymentRequest.id. */
  id: string;
  status: ReceiptStatus;
  protocol: Protocol;
  origin: string;
  displayDomain: string;
  /** Path only, no query string (E18). */
  resourcePath: string;
  asset: Pick<Asset, 'code' | 'contract'>;
  amount: Amount;
  payTo: string;
  /** Kept until a final status; reused for retries (Decision.md D15). */
  signed?: SignedPayment;
  txHash?: string;
  failureReason?: import('./errors.js').PennyErrorCode;
  deviceId: string;
  surface: Surface;
  createdAt: EpochMs;
  settledAt?: EpochMs;
}

// ---------------------------------------------------------------- wallet and devices

export interface WalletRecord {
  /** Smart account C-address. */
  contractId: string;
  /** Passkey credential ID. PWA only. */
  credentialId?: string;
  network: Network;
  label: string;
  createdAt: EpochMs;
}

export interface DeviceKey {
  id: string;
  /** The wallet (C-address) whose rule this is. Rule IDs repeat across wallets (D31), so without it a device is never used. */
  walletId?: string;
  /** On-chain context rule ID. */
  contextRuleId: number;
  /** Ed25519 public key. */
  publicKey: string;
  surface: Surface;
  label: string;
  /** Mirror of the on-chain limit: with approved sellers, what all of them together may take (D48). */
  capPerPeriod: Amount;
  periodSeconds: number;
  /** Default 1 USDC; on-chain if the P1 site-budget policy is installed. */
  siteBudgetPerDay: Amount;
  /** The only sellers this device may pay, each up to its share of the limit, enforced on-chain (D47, D48). */
  sellers?: { address: string; name: string }[];
  revoked: boolean;
  createdAt: EpochMs;
}

export interface CapUsage {
  deviceId: string;
  spent: Amount;
  remaining: Amount;
  resetsAt?: EpochMs;
  /** True when computed from local receipts because the chain doesn't expose usage (B9). */
  estimated: boolean;
  fetchedAt: EpochMs;
}

// ---------------------------------------------------------------- sites and settings

export interface SiteRule {
  origin: string;
  trusted: boolean;
  /** 30 days after the user ticks "Trust this site" (E14). */
  trustedUntil?: EpochMs;
  /** Rejections in the last hour. */
  rejectCount: number;
  /** Set for 1 hour after 3 rejections (E15). */
  mutedUntil?: EpochMs;
  /** For the 10 s auto-pay rate limit (E1). */
  lastAutoPayAt?: EpochMs;
  updatedAt: EpochMs;
}

export interface Settings {
  /** Default 0.10 USDC = 1_000_000n. */
  autoPayLimit: Amount;
  /** Default 1 USDC = 10_000_000n. */
  defaultSiteBudgetPerDay: Amount;
  network: Network;
}

// ---------------------------------------------------------------- defaults (PRD.md §6; changing needs the user's OK)

export const DEFAULTS = {
  autoPayLimit: 1_000_000n,
  siteBudgetPerDay: 10_000_000n,
  webCapPerDay: 50_000_000n,
  extensionCapPerDay: 50_000_000n,
  cliCapPerDay: 10_000_000n,
  faucetClaim: 20_000_000n,
  rateLimitMs: 10_000,
  trustDurationMs: 30 * 24 * 60 * 60 * 1000,
  muteAfterRejections: 3,
  muteDurationMs: 60 * 60 * 1000,
  capCacheMs: 15_000,
  maxSignatureSeconds: 120,
} as const;
