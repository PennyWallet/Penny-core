/**
 * Getting back in, and shutting a lost device out (R8.03, W6):
 * - addBackupPasskey: a second passkey with an owner rule of its own, so either one manages the wallet alone.
 *   Adding it to the first passkey's rule would make every change need both.
 * - removeAccess: removes any passkey or device rule by number, including ones this browser has never seen
 *   (the lost phone's). Never the passkey in use, so the wallet always keeps an owner.
 *
 * A backup passkey is a second key someone could steal: whoever holds it owns the wallet.
 *
 * Roadmap: R8.03 · Req: W6, L4 · Design: Decision.md D36
 */
import { Address, Contract, hash, StrKey, xdr } from '@stellar/stellar-sdk';
import {
  createDefaultContext,
  createWebAuthnSigner,
  type StorageAdapter,
  type TransactionResult,
} from 'smart-account-kit';
import type { PennyConfig } from '../config/schema.js';
import { PennyError } from '../errors.js';
import type { OnChainRule } from '../pairing/pairing.js';
import type { KeyStore, Store } from '../storage/types.js';
import type { WalletHandoff } from './handoff.js';
import type { OnboardingKit } from './passkey-wallet.js';
import type { NamedRule } from './rpc-chain.js';

/** One rule on the wallet, as a person would describe it. */
export interface WalletAccess {
  ruleId: number;
  /** passkey: can do anything. device: its own daily limit, USDC only. other: not something Penny made. */
  kind: 'passkey' | 'device' | 'other';
  name: string;
  /** Passkeys: which one (base64url). */
  credentialId?: string;
}

const PUBLIC_KEY_BYTES = 65;

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The passkey a signer stands for: the verifier's key data is the public key, then the credential ID. */
function passkeyOf(
  signer: OnChainRule['signers'][number],
  webauthnVerifier: string,
): string | undefined {
  const [verifier, key] = signer.values;
  if (signer.tag !== 'External' || verifier !== webauthnVerifier) return undefined;
  if (!(key instanceof Uint8Array) || key.length <= PUBLIC_KEY_BYTES) return undefined;
  return toBase64Url(key.subarray(PUBLIC_KEY_BYTES));
}

export function describeAccess(rule: NamedRule, webauthnVerifier: string): WalletAccess {
  const base = { ruleId: rule.id, name: rule.name };
  const [signer] = rule.signers;
  const credentialId = signer && passkeyOf(signer, webauthnVerifier);
  if (
    rule.context_type.tag === 'Default' &&
    rule.signers.length === 1 &&
    credentialId !== undefined
  )
    return { ...base, kind: 'passkey', credentialId };
  return {
    ...base,
    kind:
      rule.context_type.tag === 'CallContract' && rule.name.startsWith('dev:') ? 'device' : 'other',
  };
}

function base64UrlBytes(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** The wallet this passkey created, if it exists: its address follows from the credential ID (the kit's salt). */
export async function walletMadeWith(
  kit: Pick<OnboardingKit, 'deployerPublicKey' | 'networkPassphrase' | 'rpc'>,
  credentialId: string,
): Promise<string | undefined> {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(kit.networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(kit.deployerPublicKey).toScAddress(),
          salt: hash(base64UrlBytes(credentialId)),
        }),
      ),
    }),
  );
  const contractId = StrKey.encodeContract(hash(preimage.toXdr()));
  const { entries } = await kit.rpc.getLedgerEntries(new Contract(contractId).getFootprint());
  return entries.length === 0 ? undefined : contractId;
}

export interface Recovery {
  /**
   * Two passkey prompts: the new passkey is created, then the current one signs its owner rule. Returns the
   * recovery link's contents: public facts another browser needs to find the wallet from the backup passkey.
   */
  addBackupPasskey(): Promise<{ ruleId: number; tx: string; handoff: WalletHandoff }>;
  /** Passkey prompt: removes a passkey's or device's rule. Refuses the passkey in use. */
  removeAccess(ruleId: number): Promise<{ tx?: string }>;
}

export interface RecoveryDeps {
  kit: OnboardingKit;
  kitStorage?: Pick<StorageAdapter, 'get' | 'save' | 'delete'>;
  store: Pick<Store, 'wallet' | 'devices'>;
  keyStore: KeyStore;
  config: Pick<PennyConfig, 'webauthnVerifier'>;
  ensureConnected(contractId: string): Promise<void>;
  passkeyError(err: unknown): PennyError;
  ruleGone(ruleId: number): Promise<boolean>;
}

export function createRecovery(deps: RecoveryDeps): Recovery {
  const { kit } = deps;
  const connected = async (): Promise<{ contractId: string; credentialId: string }> => {
    const wallet = await deps.store.wallet.get();
    if (wallet === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
    await deps.ensureConnected(wallet.contractId);
    if (kit.credentialId === undefined)
      throw new PennyError('INVALID_REQUEST', 'Connect your wallet with its passkey first');
    return { contractId: wallet.contractId, credentialId: kit.credentialId };
  };
  const submit = async (build: () => Promise<unknown>, what: string): Promise<string> => {
    let done: TransactionResult;
    try {
      done = await kit.signAndSubmitAdmin((await build()) as never);
    } catch (err) {
      throw deps.passkeyError(err);
    }
    if (!done.success)
      throw new PennyError('SETTLEMENT_FAILED', `${what} failed: ${done.error.message}`);
    return done.hash;
  };

  return {
    async addBackupPasskey() {
      const { contractId, credentialId } = await connected();
      const storage = deps.kitStorage;
      const current = await storage?.get(credentialId);
      const birth = {
        birthWasmHash: current?.birthWasmHash,
        creationTransactionHash: current?.creationTransactionHash,
        creationLedger: current?.creationLedger,
        birthConstructorArgsHash: current?.birthConstructorArgsHash,
      };
      const { birthWasmHash, creationTransactionHash, creationLedger, birthConstructorArgsHash } =
        birth;
      if (
        storage === undefined ||
        birthWasmHash === undefined ||
        creationTransactionHash === undefined ||
        creationLedger === undefined ||
        birthConstructorArgsHash === undefined
      ) {
        throw new PennyError(
          'INVALID_REQUEST',
          "This browser doesn't have the wallet's creation record. Add the backup in the browser you created it in.",
        );
      }
      let created;
      try {
        created = await kit.credentials.create({ nickname: 'Penny backup', appName: 'Penny' });
      } catch (err) {
        throw deps.passkeyError(err);
      }
      let ruleId: number;
      let tx: string;
      try {
        let id = -1;
        tx = await submit(async () => {
          const add = await kit.rules.add(
            createDefaultContext(),
            'owner:backup',
            [
              createWebAuthnSigner(
                deps.config.webauthnVerifier,
                created.publicKey,
                created.credentialId,
              ),
            ],
            new Map(),
          );
          id = add.result.id;
          return add;
        }, 'Adding the backup passkey');
        ruleId = id;
        // Read it back: a rule with a second signer or a policy would not be a backup that works alone.
        let rule: OnChainRule;
        try {
          rule = (await kit.rules.get(ruleId)).result;
        } catch (err) {
          throw deps.passkeyError(err);
        }
        const [signer] = rule.signers;
        if (
          rule.context_type.tag !== 'Default' ||
          rule.signers.length !== 1 ||
          rule.policies.length !== 0 ||
          signer === undefined ||
          passkeyOf(signer, deps.config.webauthnVerifier) !== created.credentialId
        ) {
          throw new PennyError(
            'SIGNING_FAILED',
            "The backup passkey's rule isn't what Penny asked for",
          );
        }
      } catch (err) {
        await storage.delete(created.credentialId).catch(() => undefined);
        throw err;
      }
      await storage.save({
        ...created,
        contractId,
        isPrimary: false,
        associationVerified: true,
        contextRuleId: ruleId,
        deploymentStatus: 'deployed',
        birthWasmHash,
        creationTransactionHash,
        creationLedger,
        birthConstructorArgsHash,
      });
      return {
        ruleId,
        tx,
        handoff: {
          contractId,
          credentialId: created.credentialId,
          publicKey: created.publicKey,
          birthWasmHash,
          creationTransactionHash,
          creationLedger,
          backup: { ruleId, constructorArgsHash: birthConstructorArgsHash },
        },
      };
    },

    async removeAccess(ruleId) {
      const { contractId, credentialId } = await connected();
      const forgetDevice = async () => {
        for (const d of await deps.store.devices.list()) {
          if (d.walletId !== contractId || d.contextRuleId !== ruleId || d.revoked) continue;
          await deps.store.devices.put({ ...d, revoked: true });
          await deps.keyStore.remove(d.id);
        }
      };
      if (await deps.ruleGone(ruleId)) {
        await forgetDevice();
        return {};
      }
      const rule = (await kit.rules.get(ruleId)).result;
      if (rule.signers.some((s) => passkeyOf(s, deps.config.webauthnVerifier) === credentialId))
        throw new PennyError(
          'INVALID_REQUEST',
          "That's the passkey you're using now. Removing it would lock you out.",
        );
      const tx = await submit(() => kit.rules.remove(ruleId), 'Removing it');
      if (!(await deps.ruleGone(ruleId)))
        throw new PennyError('SETTLEMENT_FAILED', 'The rule is still on-chain');
      await forgetDevice();
      return { tx };
    },
  };
}
