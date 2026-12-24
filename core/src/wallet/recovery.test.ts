/**
 * Backup passkey and access removal (R8.03): the backup gets a rule of its own, a half-made one leaves nothing
 * behind, the recovery link reopens the wallet, a link using another wallet's main passkey is refused, and the
 * passkey in use can't be removed. testnet proof: scripts/integration.ts step 9.
 *
 * Roadmap: R8.03 · Req: W6
 */
import { Keypair } from '@stellar/stellar-sdk';
import type { StoredCredential, TransactionResult } from 'smart-account-kit';
import { describe, expect, it, vi } from 'vitest';
import type { OnChainRule } from '../pairing/pairing.js';
import type { DeviceKey, WalletRecord } from '../types.js';
import { parseConfig } from '../config/schema.js';
import { encodeHandoff, parseHandoff } from './handoff.js';
import {
  createPasskeyKit,
  createPasskeyWallet,
  type OnboardingKit,
  type PasskeyWalletDeps,
} from './passkey-wallet.js';
import { describeAccess, walletMadeWith } from './recovery.js';

const CONTRACT = 'CBF2OXIRLCIKYP6OKMYUHR52BPYQ4PO5V6DDUL5IVMCT746ZCAQFSWFI';
/** The passkey that really created CONTRACT on testnet (2026-12-24). */
const MAIN = 'VNtAb5IOkQBgH3vduAf8fg';
const BACKUP = 'QkJCQkJCQkJCQkJCQkJCQg';
const KEY = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : i));
const HASH = 'a'.repeat(64);
const VERIFIER = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const PASSPHRASE = 'Test SDF Network ; September 2015';

const passkeySigner = (credentialId: string) => ({
  tag: 'External',
  values: [
    VERIFIER,
    Uint8Array.from([
      ...KEY,
      ...Array.from(atob(credentialId.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
        c.charCodeAt(0),
      ),
    ]),
  ] as unknown[],
});
const birth = {
  birthWasmHash: 'c'.repeat(64),
  creationTransactionHash: 'd'.repeat(64),
  creationLedger: 42,
  birthConstructorArgsHash: 'e'.repeat(64),
};
const main: StoredCredential = {
  credentialId: MAIN,
  publicKey: KEY,
  contractId: CONTRACT,
  createdAt: 1,
  deploymentStatus: 'deployed',
  ...birth,
};

function setup(over: Partial<OnboardingKit> = {}, records: StoredCredential[] = [main]) {
  const rules = new Map<number, OnChainRule>([
    [0, { id: 0, context_type: { tag: 'Default' }, signers: [passkeySigner(MAIN)], policies: [] }],
    [
      1,
      {
        id: 1,
        context_type: { tag: 'CallContract', values: [USDC] },
        signers: [{ tag: 'External', values: ['CX', new Uint8Array(32)] }],
        policies: ['CP'],
      },
    ],
  ]);
  const stored = new Map(records.map((c) => [c.credentialId, c]));
  let wallet: WalletRecord | undefined = {
    contractId: CONTRACT,
    credentialId: MAIN,
    network: 'stellar:testnet',
    label: 'Ada',
    createdAt: 5,
  };
  const devices: DeviceKey[] = [];
  const removedKeys: string[] = [];
  // Like the chain: a change happens when the signed transaction is submitted, not when it is built.
  let queued: () => void = () => undefined;
  const kit: OnboardingKit = {
    contractId: CONTRACT,
    credentialId: MAIN,
    deployerPublicKey: Keypair.random().publicKey(),
    networkPassphrase: PASSPHRASE,
    rpc: { getLedgerEntries: () => Promise.resolve({ entries: [], latestLedger: 1 }) },
    credentials: {
      create: vi.fn(() => {
        const c: StoredCredential = {
          credentialId: BACKUP,
          publicKey: KEY,
          contractId: '',
          createdAt: 9,
          isPrimary: true,
          deploymentStatus: 'pending',
        };
        stored.set(BACKUP, c);
        return Promise.resolve(c);
      }),
    },
    createWallet: () => Promise.reject(new Error('not used')),
    connectWallet: vi.fn(() => Promise.resolve({ credentialId: BACKUP, contractId: CONTRACT })),
    rules: {
      add: vi.fn((ctx, _name, signers, policies) => {
        queued = () =>
          rules.set(2, {
            id: 2,
            context_type: ctx as OnChainRule['context_type'],
            signers: signers as never,
            policies: [...policies.keys()],
          });
        return Promise.resolve({ result: { id: 2 } });
      }),
      get: vi.fn((id: number) => {
        const rule = rules.get(id);
        return rule === undefined
          ? Promise.reject(new Error('Error(Contract, #3000)'))
          : Promise.resolve({ result: rule });
      }),
      remove: vi.fn((id: number) => {
        queued = () => rules.delete(id);
        return Promise.resolve({});
      }),
    },
    convertPolicyParams: (_t, p) => p,
    signAndSubmitAdmin: vi.fn((): Promise<TransactionResult> => {
      queued();
      return Promise.resolve({ success: true, hash: HASH });
    }),
    ...over,
  };
  const deps: PasskeyWalletDeps = {
    kit,
    kitStorage: {
      get: (id) => Promise.resolve(stored.get(id) ?? null),
      save: (c) => Promise.resolve(void stored.set(c.credentialId, c)),
      delete: (id) => Promise.resolve(void stored.delete(id)),
    },
    keyStore: {
      generate: () => Promise.reject(new Error('not used')),
      sign: () => Promise.reject(new Error('not used')),
      remove: (id) => Promise.resolve(void removedKeys.push(id)),
    },
    config: {
      usdcSac: USDC,
      ed25519Verifier: 'CX',
      webauthnVerifier: VERIFIER,
      spendingLimitPolicy: 'CP',
    },
    now: () => 1000,
    store: {
      wallet: {
        get: () => Promise.resolve(wallet),
        set: (w) => Promise.resolve(void (wallet = w)),
      },
      devices: {
        list: () => Promise.resolve([...devices]),
        put: (d) => {
          const i = devices.findIndex((x) => x.id === d.id);
          if (i === -1) devices.push(d);
          else devices[i] = d;
          return Promise.resolve();
        },
      },
    },
  };
  return {
    app: createPasskeyWallet(deps),
    kit,
    rules,
    stored,
    devices,
    removedKeys,
    forgetWallet: () => (wallet = undefined),
  };
}

describe('addBackupPasskey', () => {
  it('gives the new passkey an owner rule of its own, with no second signer and no limit', async () => {
    const s = setup();
    const out = await s.app.addBackupPasskey();
    expect(out).toMatchObject({ ruleId: 2, tx: HASH });
    expect(s.rules.get(0)?.signers).toHaveLength(1); // the main passkey's rule is untouched
    expect(s.rules.get(2)).toMatchObject({ context_type: { tag: 'Default' }, policies: [] });
    expect(s.rules.get(2)?.signers).toHaveLength(1);
    expect(s.stored.get(BACKUP)).toMatchObject({
      contractId: CONTRACT,
      isPrimary: false,
      contextRuleId: 2,
      ...birth,
    });
  });

  it('its link opens the wallet in an empty browser, and that browser can pass it on', async () => {
    const { handoff } = await setup().app.addBackupPasskey();
    const received = parseHandoff(encodeHandoff(handoff));
    expect(received).toEqual(handoff);
    const other = setup({}, []);
    other.forgetWallet();
    expect(await other.app.connectFromHandoff(received)).toMatchObject({
      contractId: CONTRACT,
      credentialId: BACKUP,
    });
    expect(other.kit.connectWallet).toHaveBeenCalledWith({
      credentialId: BACKUP,
      contractId: CONTRACT,
      fresh: true,
    });
    expect(await other.app.exportHandoff()).toEqual(handoff);
  });

  it('its link can be shown again later, in the browser that added it', async () => {
    const s = setup();
    const { handoff } = await s.app.addBackupPasskey();
    expect(await s.app.exportHandoff(BACKUP)).toEqual(handoff);
    expect((await s.app.exportHandoff()).credentialId).toBe(MAIN);
    await expect(s.app.exportHandoff('unknown')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it("refuses a link that opens someone else's wallet with your main passkey", async () => {
    const { handoff } = await setup().app.addBackupPasskey();
    const victim = setup(
      {
        rpc: {
          getLedgerEntries: () => Promise.resolve({ entries: [{} as never], latestLedger: 1 }),
        },
      },
      [],
    );
    await expect(victim.app.connectFromHandoff(handoff)).rejects.toThrow(/isn't safe/);
    expect(victim.kit.connectWallet).not.toHaveBeenCalled();
    expect(victim.stored.size).toBe(0);
  });

  it('leaves nothing behind when signing fails, or the rule is not what was asked for', async () => {
    const failed = setup({
      signAndSubmitAdmin: () =>
        Promise.resolve({ success: false, hash: HASH, error: new Error('no') } as never),
    });
    await expect(failed.app.addBackupPasskey()).rejects.toMatchObject({
      code: 'SETTLEMENT_FAILED',
    });
    expect(failed.stored.has(BACKUP)).toBe(false);

    const shared = setup();
    const get = shared.kit.rules.get;
    shared.kit.rules.get = async (id) => {
      const rule = (await get(id)).result;
      return { result: { ...rule, signers: [...rule.signers, passkeySigner(MAIN)] } };
    };
    await expect(shared.app.addBackupPasskey()).rejects.toMatchObject({ code: 'SIGNING_FAILED' });
    expect(shared.stored.has(BACKUP)).toBe(false);
  });

  it("needs the wallet's creation record, before making a passkey", async () => {
    const s = setup({}, []);
    await expect(s.app.addBackupPasskey()).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(s.kit.credentials.create).not.toHaveBeenCalled();
  });
});

describe('removeAccess', () => {
  it('never removes the passkey in use', async () => {
    const s = setup();
    await expect(s.app.removeAccess(0)).rejects.toThrow(/lock you out/);
    expect(s.kit.rules.remove).not.toHaveBeenCalled();
  });

  it('lets the backup remove a lost main passkey, and a device this browser never knew', async () => {
    const s = setup({ credentialId: BACKUP });
    expect(await s.app.removeAccess(0)).toEqual({ tx: HASH });
    expect(await s.app.removeAccess(1)).toEqual({ tx: HASH });
    expect([...s.rules.keys()]).toEqual([]);
  });

  it("marks this browser's own record of that device revoked, but not another wallet's", async () => {
    const s = setup();
    const device = (id: string, walletId: string) =>
      ({ id, walletId, contextRuleId: 1, revoked: false }) as DeviceKey;
    s.devices.push(device('mine', CONTRACT), device('other', 'COTHER'));
    await s.app.removeAccess(1);
    expect(s.devices.map((d) => [d.id, d.revoked])).toEqual([
      ['mine', true],
      ['other', false],
    ]);
    expect(s.removedKeys).toEqual(['mine']);
    expect(await s.app.removeAccess(1)).toEqual({}); // already gone
  });
});

describe('reading access', () => {
  it('tells passkeys, devices and anything else apart', () => {
    const rule = (over: object) => ({
      id: 3,
      name: 'x',
      context_type: { tag: 'Default' },
      signers: [passkeySigner(BACKUP)],
      policies: [],
      ...over,
    });
    expect(describeAccess(rule({}), VERIFIER)).toMatchObject({
      kind: 'passkey',
      credentialId: BACKUP,
    });
    expect(
      describeAccess(rule({ name: 'dev:web-1', context_type: { tag: 'CallContract' } }), VERIFIER)
        .kind,
    ).toBe('device');
    expect(
      describeAccess(rule({ signers: [{ tag: 'Delegated', values: ['G'] }] }), VERIFIER).kind,
    ).toBe('other');
    expect(describeAccess(rule({ signers: [] }), VERIFIER).kind).toBe('other');
  });

  it('finds the wallet a passkey created: the real testnet pair', async () => {
    const config = parseConfig({
      NETWORK: 'stellar:testnet',
      RPC_URL: 'https://rpc.test',
      HORIZON_URL: 'https://horizon.test',
      INDEXER_URL: 'https://indexer.test',
      USDC_SAC: USDC,
      USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      ACCOUNT_WASM_HASH: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
      WEBAUTHN_VERIFIER: VERIFIER,
      ED25519_VERIFIER: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
      SPENDING_LIMIT_POLICY: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
      RELAYER_URL: 'https://relay.test',
      PWA_ORIGIN: 'https://wallet.test',
      MERCHANTS_ORIGIN: 'https://shops.test',
    });
    const { deployerPublicKey } = createPasskeyKit(config, {
      rpId: 'wallet.test',
      origin: 'https://wallet.test',
      testAuthenticator: {} as never,
    });
    const at = (n: number) => ({
      deployerPublicKey,
      networkPassphrase: PASSPHRASE,
      rpc: {
        getLedgerEntries: () =>
          Promise.resolve({
            entries: Array.from({ length: n }, () => ({}) as never),
            latestLedger: 1,
          }),
      },
    });
    expect(await walletMadeWith(at(1), MAIN)).toBe(CONTRACT);
    expect(await walletMadeWith(at(0), MAIN)).toBeUndefined();
  });
});
