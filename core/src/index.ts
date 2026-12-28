/**
 * Public API of @penny/core. Apps import ONLY from here (package.json exports "." only).
 * Decision, signing and protocol internals stay private: apps go through createPenny().
 *
 * Roadmap: R3.17 · Design: project_structure.md §2
 */

// Types, errors, money
export * from './types.js';
export * from './errors.js';
export * from './money/amount.js';

// Entry point
export { createPenny, type ChainIo, type Penny } from './penny.js';
export type { Logger, Platform } from './platform.js';
export type { ApprovalResult, Approver, PennyFetchOptions } from './pipeline/fetch.js';
export { headersForOtherSite, sameOrigin } from './pipeline/redirect.js';

// Config
export { configSchema, parseConfig, SERVER_ONLY_KEYS, type PennyConfig } from './config/schema.js';
export {
  ACCOUNT_WASM_HASH_V080,
  TESTNET,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
  TESTNET_USDC,
} from './config/networks.js';

// Storage: Dexie for browsers; row formats and a secret-backed key store for the CLI's file store
export type { KeyStore, Store } from './storage/types.js';
export { createDexieKeyStore, createDexieStore, PennyDb } from './storage/dexie-store.js';
export { DEFAULT_SETTINGS, storeRows } from './storage/rows.js';
export { createSecretKeyStore, type SecretVault } from './storage/secret-key-store.js';

// Chain access helpers, for building ChainIo
export {
  rpcChainReader,
  type ChainReader,
  type RpcAndKit,
  type WalletAdmin,
  type WalletReader,
} from './wallet/wallet-service.js';
export { activeDevice, walletDevices } from './wallet/devices.js';
export type { SellerUsageData, SpendingLimitData } from './wallet/cap-usage.js';
export {
  parseContextRule,
  parseSpendingLimitData,
  type NamedRule,
  rpcChainIo,
  type RpcChainOptions,
} from './wallet/rpc-chain.js';
export {
  createKitStorage,
  createPasskeyKit,
  createPasskeyWallet,
  type OnboardingKit,
  type PasskeyKitOptions,
  type PasskeyWallet,
} from './wallet/passkey-wallet.js';
export {
  encodeHandoff,
  handoffCodeFrom,
  handoffLink,
  parseHandoff,
  type WalletHandoff,
} from './wallet/handoff.js';
export type { WalletAccess } from './wallet/recovery.js';
export { rpcLedgerClock, type LedgerClock, type LedgerRpc } from './signing/expiry.js';
export { IN_FLIGHT_STATUSES, type ChainOutcome } from './receipts/receipts.js';

// Pairing: the PWA side reads the approve link; devices use penny.pairing
export {
  DAILY_LIMIT_LEDGERS,
  pairingCode,
  parseApproveFragment,
  type OnChainLimit,
  type OnChainRule,
  type PairingCallback,
  type PairingCheck,
  type PairingRequest,
  type RuleReader,
} from './pairing/pairing.js';
export {
  MAX_SELLERS,
  sellersSchema,
  sellerShare,
  type ApprovedSeller,
  type OnChainSellers,
} from './pairing/sellers.js';

// Protocol adapter contract (x402 and MPP charge implement it)
export type { ProtocolAdapter } from './protocols/types.js';
// For the shops server, whose payment checks use the same library.
export { limitLedgerTimesWait } from './protocols/ledger-times.js';
