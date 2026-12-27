/**
 * Passkey wallet: create (deploy through /relay, fees sponsored, D24) and reconnect, via smart-account-kit.
 * Lives in core because the kit is a core dependency; only the PWA calls it, so the passkey is still used in
 * apps/web alone (D11). The kit is pointed at configured endpoints only (Constraints.md §3.2): RPC_URL,
 * RELAYER_URL, HORIZON_URL (old creation transactions, D26) and INDEXER_URL (connecting from a new browser, T27).
 *
 * Roadmap: R5.03 · Req: W1, W2 · Design: ARCHITECTURE.md §8.1, Decision.md D11, D24
 */
import { StrKey, type rpc } from '@stellar/stellar-sdk';
import {
  createCallContractContext,
  createEd25519Signer,
  createSpendingLimitParams,
  IndexedDBStorage,
  LEDGERS_PER_DAY,
  MemoryStorage,
  SmartAccountErrorCode,
  SmartAccountKit,
  WalletCodeNotAcceptedError,
  WalletOwnershipError,
  WalletProvenanceError,
  WebAuthnError,
  type ConnectWalletResult,
  type CreateWalletResult,
  type SmartAccountConfig,
  type StorageAdapter,
  type StoredCredential,
  type TransactionResult,
} from 'smart-account-kit';
import type { PennyConfig } from '../config/schema.js';
import { TESTNET_PASSPHRASE } from '../config/networks.js';
import { PennyError } from '../errors.js';
import type { WalletHandoff } from './handoff.js';
import { createRecovery, walletMadeWith, type Recovery } from './recovery.js';
import {
  verifyPairing,
  type OnChainRule,
  type PairingCallback,
  type PairingRequest,
} from '../pairing/pairing.js';
import {
  sellerPolicyParams,
  sellersSchema,
  sellerShare,
  type ApprovedSeller,
} from '../pairing/sellers.js';
import type { KeyStore, Store } from '../storage/types.js';
import {
  DEFAULTS,
  type Amount,
  type DeviceKey,
  type EpochMs,
  type Surface,
  type WalletRecord,
} from '../types.js';

/** The kit calls Penny uses for onboarding (a seam for tests). */
export interface OnboardingKit {
  createWallet(
    appName: string,
    userName: string,
    options: { autoSubmit: true },
  ): Promise<CreateWalletResult & { submitResult?: TransactionResult }>;
  connectWallet(
    options: { prompt: true } | { credentialId: string; contractId: string; fresh: true },
  ): Promise<ConnectWalletResult | null>;
  readonly contractId: string | undefined;
  readonly credentialId: string | undefined;
  readonly deployerPublicKey: string;
  readonly networkPassphrase: string;
  readonly rpc: Pick<rpc.Server, 'getLedgerEntries'>;
  readonly credentials: {
    create(options: { nickname: string; appName: string }): Promise<StoredCredential>;
  };
  readonly rules: {
    add(
      contextType: ReturnType<typeof createCallContractContext>,
      name: string,
      signers: ReturnType<typeof createEd25519Signer>[],
      policies: Map<string, unknown>,
    ): Promise<{ result: { id: number } }>;
    get(id: number): Promise<{ result: OnChainRule }>;
    remove(id: number): Promise<unknown>;
  };
  convertPolicyParams(policyType: 'spending_limit', params: unknown): unknown;
  signAndSubmitAdmin(transaction: never): Promise<TransactionResult>;
}

export interface PasskeyKitOptions {
  /** WebAuthn relying party: the PWA's host name. */
  rpId: string;
  /** The PWA origin the passkey is used from. */
  origin: string;
  /** IndexedDB name for the kit's credential records (it refuses to reconnect without them). */
  storageName?: string;
  /**
   * Scripts and tests only (Node has no WebAuthn or IndexedDB): a software authenticator for the kit's
   * documented testing hook, with in-memory storage. The PWA never passes this.
   */
  testAuthenticator?: NonNullable<SmartAccountConfig['webAuthn']>;
  /** The kit's credential storage, when the caller also hands it to `createPasskeyWallet` (handoff, D26). */
  storage?: StorageAdapter;
}

/** The kit's credential storage: IndexedDB in the PWA, memory for scripts and tests. */
export function createKitStorage(
  opts: { storageName?: string | undefined; inMemory?: boolean } = {},
): StorageAdapter {
  return opts.inMemory === true
    ? new MemoryStorage()
    : new IndexedDBStorage(opts.storageName ?? 'penny-kit');
}

/** The real kit for the PWA. Call only from apps/web. */
export function createPasskeyKit(config: PennyConfig, opts: PasskeyKitOptions): SmartAccountKit {
  return new SmartAccountKit({
    rpcUrl: config.rpcUrl,
    networkPassphrase: TESTNET_PASSPHRASE,
    accountWasmHash: config.accountWasmHash,
    webauthnVerifierAddress: config.webauthnVerifier,
    rpId: opts.rpId,
    rpName: 'Penny',
    allowedOrigins: [opts.origin],
    storage:
      opts.storage ??
      createKitStorage({
        storageName: opts.storageName,
        inMemory: opts.testAuthenticator !== undefined,
      }),
    relayerUrl: config.relayerUrl,
    // History for a wallet whose creation transaction is older than RPC retention (handoff, D26; T26).
    horizonUrl: config.horizonUrl,
    // The kit's own proof of which wallet a passkey deployed: lets a new browser connect safely (T27, R5.14).
    indexerUrl: config.indexerUrl,
    ...(opts.testAuthenticator === undefined ? {} : { webAuthn: opts.testAuthenticator }),
  });
}

export interface PasskeyWallet extends Recovery {
  /** Passkey prompt, then deploy through /relay. Resolves once the wallet is on-chain and saved. */
  create(label: string): Promise<{ wallet: WalletRecord; deployTx: string }>;
  /** Passkey prompt; reconnects a wallet this browser has created or connected before. */
  connect(): Promise<WalletRecord>;
  /**
   * The wallet's public birth facts, for opening it in another browser (D26). Only a browser that created or
   * verified the wallet has them.
   */
  /** Pass a backup passkey's ID to get its recovery link instead (only in a browser that added or used it). */
  exportHandoff(credentialId?: string): Promise<WalletHandoff>;
  /**
   * Another browser's handoff: stored as an unverified claim, then the kit checks it on-chain and asks for a
   * fresh passkey assertion for exactly that credential. Nothing is saved if any check fails.
   */
  connectFromHandoff(handoff: WalletHandoff): Promise<WalletRecord>;
  /**
   * Passkey prompt: adds this device's on-chain rule (USDC calls only, one Ed25519 device key, daily
   * spending limit), confirms the rule on-chain, then saves the device. The key never leaves the KeyStore.
   */
  addDevice(input: { surface: Surface; label: string; capPerPeriod: Amount }): Promise<{
    device: DeviceKey;
    tx: string;
  }>;
  /**
   * Passkey prompt: removes the device's on-chain rule, so its key can no longer move money (L4). Confirms
   * the rule is gone on-chain, then marks the device revoked and deletes its key if it lives here. No `tx`
   * when the rule was already gone (removed elsewhere, or an earlier try that couldn't be confirmed).
   */
  revokeDevice(deviceId: string): Promise<{ device: DeviceKey; tx?: string }>;
  /**
   * PWA /approve: passkey prompt adds a rule for ANOTHER device's public key (extension, CLI), after the user
   * checked the matching code. The cap may not exceed that surface's default. Returns the callback to send
   * back; the device still verifies it on-chain itself.
   */
  approvePairing(
    req: PairingRequest,
  ): Promise<{ device: DeviceKey; tx: string; callback: PairingCallback }>;
}

export interface PasskeyWalletDeps {
  kit: OnboardingKit;
  store: Pick<Store, 'wallet' | 'devices'>;
  keyStore: KeyStore;
  config: Pick<
    PennyConfig,
    'usdcSac' | 'ed25519Verifier' | 'webauthnVerifier' | 'spendingLimitPolicy' | 'siteBudgetPolicy'
  >;
  /** The kit's own credential storage (the same instance the kit uses), for the handoff (D26). */
  kitStorage?: Pick<StorageAdapter, 'get' | 'save' | 'delete'>;
  now(): EpochMs;
  /** 6 hex chars; rule names are at most 20 bytes, so `dev:extension-` leaves exactly 6. */
  newId?: () => string;
}

const randomHex6 = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(3)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/**
 * The kit puts the name, a timestamp and a random number in the passkey's user ID, and WebAuthn refuses one over
 * 64 bytes: that leaves about 27 for the name.
 */
const MAX_NAME_BYTES = 24;

/** One day of ledgers: the spending-limit window (rolling, spike R2.03). */
const PERIOD_SECONDS = 86_400;

/** A cancelled or failed passkey prompt is the user's choice, not a Penny failure. */
function passkeyError(err: unknown): PennyError {
  if (err instanceof PennyError) return err;
  const cancelled =
    (err instanceof WebAuthnError && err.code === SmartAccountErrorCode.WEBAUTHN_CANCELLED) ||
    (err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'AbortError'));
  if (cancelled) {
    return new PennyError('USER_REJECTED', 'The passkey prompt was cancelled', { cause: err });
  }
  if (err instanceof WebAuthnError && err.code === SmartAccountErrorCode.WEBAUTHN_NOT_SUPPORTED) {
    return new PennyError('INVALID_REQUEST', "This browser can't use passkeys", { cause: err });
  }
  if (err instanceof WebAuthnError) {
    return new PennyError('SIGNING_FAILED', 'The passkey could not be used', { cause: err });
  }
  if (
    err instanceof WalletProvenanceError ||
    err instanceof WalletOwnershipError ||
    err instanceof WalletCodeNotAcceptedError
  ) {
    return new PennyError(
      'INVALID_REQUEST',
      "That passkey doesn't own a Penny wallet Penny can verify",
      { cause: err },
    );
  }
  return new PennyError('NETWORK_ERROR', 'Could not reach Stellar testnet', { cause: err });
}

/** The account's ContextRuleNotFound, as the kit reports it. Any other error says nothing about the rule. */
const RULE_NOT_FOUND = /Error\(Contract, #3000\)/;

export function createPasskeyWallet(deps: PasskeyWalletDeps): PasskeyWallet {
  const saveConnected = async (connected: ConnectWalletResult): Promise<WalletRecord> => {
    const existing = await deps.store.wallet.get();
    const wallet: WalletRecord = {
      contractId: connected.contractId,
      credentialId: connected.credentialId,
      network: 'stellar:testnet',
      label: existing?.contractId === connected.contractId ? existing.label : 'My wallet',
      createdAt: existing?.contractId === connected.contractId ? existing.createdAt : deps.now(),
    };
    await deps.store.wallet.set(wallet);
    return wallet;
  };
  /** Admin calls sign with the passkey of this wallet; reconnect (one prompt) if the kit holds another. */
  const ensureConnected = async (contractId: string): Promise<void> => {
    if (deps.kit.contractId === contractId) return;
    let connected: ConnectWalletResult | null;
    try {
      connected = await deps.kit.connectWallet({ prompt: true });
    } catch (err) {
      throw passkeyError(err);
    }
    // The user can pick any passkey: never change one wallet's rules and record it for another.
    if (connected?.contractId !== contractId) {
      throw new PennyError(
        'INVALID_REQUEST',
        "That passkey belongs to a different wallet. Use this wallet's passkey.",
      );
    }
  };
  /** True only when the chain says the rule doesn't exist; an unreadable chain throws. */
  const ruleGone = async (ruleId: number): Promise<boolean> => {
    try {
      await deps.kit.rules.get(ruleId);
      return false;
    } catch (err) {
      if (err instanceof Error && RULE_NOT_FOUND.test(err.message)) return true;
      throw new PennyError(
        'NETWORK_ERROR',
        "Penny couldn't check the device on-chain. Try again in a moment.",
        { cause: err },
      );
    }
  };
  /** The policy for approved sellers. Refuses rather than leave the list out: the device could then pay anyone. */
  const sellerRule = (sellers: ApprovedSeller[], dailyLimit: Amount) => {
    const { siteBudgetPolicy: policy } = deps.config;
    if (policy === undefined || !sellersSchema.safeParse(sellers).success)
      throw new PennyError('INVALID_REQUEST', "This wallet can't limit a device to these sellers");
    const each = sellerShare(dailyLimit, sellers.length);
    if (each === 0n)
      throw new PennyError(
        'INVALID_REQUEST',
        'This daily limit is too small for that many sellers',
      );
    return {
      policy,
      params: sellerPolicyParams(sellers, each, LEDGERS_PER_DAY),
      total: each * BigInt(sellers.length),
    };
  };
  /** One passkey signature adds the rule; then the rule is read back and checked like a paired device does. */
  const addRule = async (
    contractId: string,
    d: {
      id: string;
      publicKey: string;
      surface: Surface;
      label: string;
      capPerPeriod: Amount;
      sellers?: ApprovedSeller[] | undefined;
    },
  ): Promise<{ device: DeviceKey; tx: string }> => {
    let add: { result: { id: number } };
    let submitted: TransactionResult;
    // One policy either way: the daily limit, or the approved sellers, who share that limit (D48).
    const approved = d.sellers === undefined ? undefined : sellerRule(d.sellers, d.capPerPeriod);
    try {
      const policies = new Map<string, unknown>([
        approved === undefined
          ? [
              deps.config.spendingLimitPolicy,
              deps.kit.convertPolicyParams(
                'spending_limit',
                createSpendingLimitParams(d.capPerPeriod, LEDGERS_PER_DAY),
              ),
            ]
          : [approved.policy, approved.params],
      ]);
      add = await deps.kit.rules.add(
        createCallContractContext(deps.config.usdcSac),
        `dev:${d.id}`,
        [
          createEd25519Signer(
            deps.config.ed25519Verifier,
            StrKey.decodeEd25519PublicKey(d.publicKey),
          ),
        ],
        policies,
      );
      submitted = await deps.kit.signAndSubmitAdmin(add as never);
    } catch (err) {
      throw passkeyError(err);
    }
    if (!submitted.success) {
      throw new PennyError(
        'SETTLEMENT_FAILED',
        `Adding the device failed: ${submitted.error.message}`,
      );
    }
    const contextRuleId = add.result.id;
    // Same check a paired extension or CLI runs: never trust our own submit result alone.
    const check = await verifyPairing(
      { contractId, ruleId: contextRuleId },
      {
        publicKey: d.publicKey,
        ed25519Verifier: deps.config.ed25519Verifier,
        usdcContract: deps.config.usdcSac,
        spendingLimitPolicy: deps.config.spendingLimitPolicy,
        ...(approved === undefined ? {} : { approved: { policy: approved.policy } }),
      },
      { getRule: async (_contract, ruleId) => (await deps.kit.rules.get(ruleId)).result },
    );
    if (!check.ok)
      throw new PennyError('SIGNING_FAILED', `Device rule check failed: ${check.reason}`);
    const device: DeviceKey = {
      id: d.id,
      walletId: contractId,
      contextRuleId,
      publicKey: d.publicKey,
      surface: d.surface,
      label: d.label,
      capPerPeriod: approved?.total ?? d.capPerPeriod,
      periodSeconds: PERIOD_SECONDS,
      siteBudgetPerDay: DEFAULTS.siteBudgetPerDay,
      ...(d.sellers === undefined ? {} : { sellers: d.sellers }),
      revoked: false,
      createdAt: deps.now(),
    };
    await deps.store.devices.put(device);
    return { device, tx: submitted.hash };
  };
  return {
    ...createRecovery({ ...deps, ensureConnected, passkeyError, ruleGone }),

    async create(label) {
      const name = label.trim();
      if (name.length === 0 || new TextEncoder().encode(name).length > MAX_NAME_BYTES) {
        throw new PennyError('INVALID_REQUEST', 'Use a shorter wallet name (up to 24 letters)');
      }
      let created: CreateWalletResult & { submitResult?: TransactionResult };
      try {
        created = await deps.kit.createWallet('Penny', name, { autoSubmit: true });
      } catch (err) {
        throw passkeyError(err);
      }
      const result = created.submitResult;
      if (result === undefined || !result.success) {
        throw new PennyError(
          'SETTLEMENT_FAILED',
          result === undefined
            ? 'Wallet was not deployed'
            : `Wallet deploy failed: ${result.error.message}`,
        );
      }
      const wallet: WalletRecord = {
        contractId: created.contractId,
        credentialId: created.credentialId,
        network: 'stellar:testnet',
        label: name,
        createdAt: deps.now(),
      };
      await deps.store.wallet.set(wallet);
      return { wallet, deployTx: result.hash };
    },

    async connect() {
      let connected: ConnectWalletResult | null;
      try {
        connected = await deps.kit.connectWallet({ prompt: true });
      } catch (err) {
        throw passkeyError(err);
      }
      if (connected === null) {
        throw new PennyError('INVALID_REQUEST', 'No Penny wallet found for that passkey');
      }
      return saveConnected(connected);
    },

    async exportHandoff(credentialId) {
      const wallet = await deps.store.wallet.get();
      if (wallet === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
      const id = credentialId ?? wallet.credentialId;
      const stored = id === undefined ? null : await deps.kitStorage?.get(id);
      if (
        !stored ||
        stored.contractId !== wallet.contractId ||
        stored.birthWasmHash === undefined ||
        stored.creationTransactionHash === undefined ||
        stored.creationLedger === undefined
      ) {
        throw new PennyError(
          'INVALID_REQUEST',
          "This browser doesn't have the wallet's creation record. Make the link in the browser you created it in.",
        );
      }
      return {
        contractId: wallet.contractId,
        credentialId: stored.credentialId,
        publicKey: stored.publicKey,
        birthWasmHash: stored.birthWasmHash,
        creationTransactionHash: stored.creationTransactionHash,
        creationLedger: stored.creationLedger,
        // Opened here with a backup passkey: the next browser needs to know which rule holds it.
        ...(stored.isPrimary === false &&
        stored.contextRuleId !== undefined &&
        stored.birthConstructorArgsHash !== undefined
          ? {
              backup: {
                ruleId: stored.contextRuleId,
                constructorArgsHash: stored.birthConstructorArgsHash,
              },
            }
          : {}),
      };
    },

    async connectFromHandoff(h) {
      const storage = deps.kitStorage;
      if (storage === undefined)
        throw new PennyError('INVALID_REQUEST', "Handoff isn't available here");
      // A record this browser already has (created or verified here) is never overwritten by a claim.
      const existing = await storage.get(h.credentialId);
      const savedClaim = existing === null;
      if (savedClaim && h.backup !== undefined) {
        // Anyone can add your public passkey to a wallet of theirs and send you its link. A passkey that made
        // a wallet of its own is never a backup, so such a link is refused.
        let own: string | undefined;
        try {
          own = await walletMadeWith(deps.kit, h.credentialId);
        } catch (err) {
          throw passkeyError(err);
        }
        if (own !== undefined)
          throw new PennyError(
            'INVALID_REQUEST',
            "This link isn't safe: it uses the main passkey of a different wallet. Don't use it.",
          );
      }
      if (savedClaim) {
        // No birthConstructorArgsHash: the kit treats this as unapproved and verifies everything (D26).
        const claim: StoredCredential = {
          credentialId: h.credentialId,
          publicKey: h.publicKey,
          contractId: h.contractId,
          createdAt: deps.now(),
          deploymentStatus: 'occupied',
          birthWasmHash: h.birthWasmHash,
          creationTransactionHash: h.creationTransactionHash,
          creationLedger: h.creationLedger,
          // A backup isn't in the wallet's creation, so the kit checks that by hash, then the live rule.
          ...(h.backup === undefined
            ? {}
            : {
                isPrimary: false,
                associationVerified: true,
                contextRuleId: h.backup.ruleId,
                birthConstructorArgsHash: h.backup.constructorArgsHash,
              }),
        };
        await storage.save(claim);
      }
      let connected: ConnectWalletResult | null;
      try {
        connected = await deps.kit.connectWallet({
          credentialId: h.credentialId,
          contractId: h.contractId,
          fresh: true,
        });
      } catch (err) {
        if (savedClaim) await storage.delete(h.credentialId).catch(() => undefined);
        throw passkeyError(err);
      }
      if (connected === null || connected.contractId !== h.contractId) {
        if (savedClaim) await storage.delete(h.credentialId).catch(() => undefined);
        throw new PennyError('INVALID_REQUEST', 'No Penny wallet found for that passkey');
      }
      return saveConnected(connected);
    },

    async addDevice(input) {
      const wallet = await deps.store.wallet.get();
      if (wallet === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
      if (input.capPerPeriod <= 0n)
        throw new PennyError('INVALID_REQUEST', 'Daily limit must be above zero');
      await ensureConnected(wallet.contractId);
      const id = `${input.surface}-${(deps.newId ?? randomHex6)()}`;
      const { publicKey } = await deps.keyStore.generate(id);
      try {
        const { device, tx } = await addRule(wallet.contractId, { ...input, id, publicKey });
        return { device, tx };
      } catch (err) {
        // No rule (or an unverified one) means the key is useless: drop it so it can't be mistaken for paired.
        await deps.keyStore.remove(id);
        throw err;
      }
    },
    async approvePairing(req) {
      const wallet = await deps.store.wallet.get();
      if (wallet === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
      if (!/^[1-9][0-9]{0,18}$/.test(req.capUsdc)) {
        throw new PennyError('INVALID_REQUEST', 'The requested daily limit is not a valid amount');
      }
      const cap = BigInt(req.capUsdc);
      const max = req.surface === 'cli' ? DEFAULTS.cliCapPerDay : DEFAULTS.extensionCapPerDay;
      // A pairing link can't grant more than Penny's own default for that surface.
      if (cap <= 0n || cap > max) {
        throw new PennyError(
          'INVALID_REQUEST',
          'The requested daily limit is outside what Penny allows',
        );
      }
      if (req.sellers !== undefined && req.surface !== 'cli')
        throw new PennyError('INVALID_REQUEST', 'Only a terminal can ask for approved sellers');
      const known = await deps.store.devices.list();
      if (
        known.some(
          (d) => d.walletId === wallet.contractId && d.publicKey === req.publicKey && !d.revoked,
        )
      ) {
        throw new PennyError('INVALID_REQUEST', 'This device is already paired');
      }
      await ensureConnected(wallet.contractId);
      const id = `${req.surface}-${(deps.newId ?? randomHex6)()}`;
      const { device, tx } = await addRule(wallet.contractId, {
        id,
        publicKey: req.publicKey,
        surface: req.surface,
        label: req.label,
        capPerPeriod: cap,
        sellers: req.sellers,
      });
      return {
        device,
        tx,
        callback: { contractId: wallet.contractId, ruleId: device.contextRuleId },
      };
    },
    async revokeDevice(deviceId) {
      const wallet = await deps.store.wallet.get();
      if (wallet === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
      const device = (await deps.store.devices.list()).find((d) => d.id === deviceId);
      if (device === undefined) throw new PennyError('INVALID_REQUEST', 'Unknown device');
      // The same rule number exists in other wallets: never remove this wallet's rule for another's device.
      if (device.walletId !== wallet.contractId)
        throw new PennyError('INVALID_REQUEST', 'This device belongs to a different wallet');
      if (device.revoked) throw new PennyError('DEVICE_REVOKED', 'This device is already revoked');
      await ensureConnected(wallet.contractId);
      const markRevoked = async (): Promise<DeviceKey> => {
        const revoked: DeviceKey = { ...device, revoked: true };
        await deps.store.devices.put(revoked);
        await deps.keyStore.remove(device.id);
        return revoked;
      };
      if (await ruleGone(device.contextRuleId)) return { device: await markRevoked() };
      let submitted: TransactionResult;
      try {
        const remove = await deps.kit.rules.remove(device.contextRuleId);
        submitted = await deps.kit.signAndSubmitAdmin(remove as never);
      } catch (err) {
        throw passkeyError(err);
      }
      if (!submitted.success) {
        throw new PennyError(
          'SETTLEMENT_FAILED',
          `Revoking the device failed: ${submitted.error.message}`,
        );
      }
      // Trust the chain, not our submit result: the rule must no longer be readable.
      if (!(await ruleGone(device.contextRuleId)))
        throw new PennyError('SETTLEMENT_FAILED', 'The device rule is still on-chain');
      return { device: await markRevoked(), tx: submitted.hash };
    },
  };
}
