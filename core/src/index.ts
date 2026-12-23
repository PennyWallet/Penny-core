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

// Config
export { configSchema, parseConfig, SERVER_ONLY_KEYS, type PennyConfig } from './config/schema.js';
export {
  ACCOUNT_WASM_HASH_V080,
  TESTNET,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
  TESTNET_USDC,
} from './config/networks.js';

// Storage (browser surfaces; the CLI brings its own Store)
export type { KeyStore, Store } from './storage/types.js';
export {
  createDexieKeyStore,
  createDexieStore,
  DEFAULT_SETTINGS,
  PennyDb,
} from './storage/dexie-store.js';

// Chain access helpers, for building ChainIo
export {
  rpcChainReader,
  type ChainReader,
  type RpcAndKit,
  type WalletAdmin,
  type WalletReader,
} from './wallet/wallet-service.js';
export { activeDevice, walletDevices } from './wallet/devices.js';
export type { SpendingLimitData } from './wallet/cap-usage.js';
export {
  parseContextRule,
  parseSpendingLimitData,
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
export { rpcLedgerClock, type LedgerClock, type LedgerRpc } from './signing/expiry.js';
export type { ChainOutcome } from './receipts/receipts.js';

// Pairing: the PWA side reads the approve link; devices use penny.pairing
export {
  pairingCode,
  parseApproveFragment,
  type OnChainRule,
  type PairingCallback,
  type PairingCheck,
  type PairingRequest,
  type RuleReader,
} from './pairing/pairing.js';

// Protocol adapter contract (for an MPP adapter later, P1)
export type { ProtocolAdapter } from './protocols/types.js';
