import { Keypair, scValToNative, StrKey, type xdr } from '@stellar/stellar-sdk';
import {
  SmartAccountErrorCode,
  WalletProvenanceError,
  WebAuthnError,
  type SmartAccountKit,
  type StoredCredential,
} from 'smart-account-kit';
import { describe, expect, it, vi } from 'vitest';
import { PennyError } from '../errors.js';
import type { OnChainRule, PairingRequest } from '../pairing/pairing.js';
import type { KeyStore } from '../storage/types.js';
import type { DeviceKey, WalletRecord } from '../types.js';
import type { WalletHandoff } from './handoff.js';
import {
  createPasskeyWallet,
  type OnboardingKit,
  type PasskeyWalletDeps,
} from './passkey-wallet.js';

// The real kit must fit the seam (compile-time check).
const _fits = (kit: SmartAccountKit): OnboardingKit => kit;
void _fits;

const CONTRACT = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';
const HASH = 'a'.repeat(64);
const CONFIG = {
  usdcSac: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  ed25519Verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  webauthnVerifier: 'CWEBAUTHN',
  spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
};
const WALLET: WalletRecord = {
  contractId: CONTRACT,
  credentialId: 'cred-1',
  network: 'stellar:testnet',
  label: 'Ada',
  createdAt: 5,
};

function harness(over: Partial<OnboardingKit> = {}, opts: { wallet?: WalletRecord } = {}) {
  let wallet = opts.wallet;
  const devices: DeviceKey[] = [];
  const keys = new Map<string, string>();
  const keyStore: KeyStore = {
    generate: vi.fn((id: string) => {
      const pk = Keypair.random().publicKey();
      keys.set(id, pk);
      return Promise.resolve({ publicKey: pk });
    }),
    sign: () => Promise.reject(new Error('not used')),
    remove: vi.fn((id: string) => {
      keys.delete(id);
      return Promise.resolve();
    }),
  };
  // The on-chain rule the fake chain "stores" for whatever key was last added.
  let lastRule: OnChainRule | undefined;
  const kit: OnboardingKit = {
    contractId: CONTRACT,
    credentialId: 'cred-1',
    deployerPublicKey: Keypair.random().publicKey(),
    networkPassphrase: 'Test SDF Network ; September 2015',
    rpc: { getLedgerEntries: () => Promise.resolve({ entries: [], latestLedger: 1 }) },
    credentials: { create: () => Promise.reject(new Error('not used')) },
    createWallet: vi.fn(() =>
      Promise.resolve({
        rawResponse: {} as never,
        credentialId: 'cred-1',
        publicKey: new Uint8Array(65),
        contractId: CONTRACT,
        submitResult: { success: true as const, hash: HASH },
      }),
    ),
    connectWallet: vi.fn(() => Promise.resolve({ credentialId: 'cred-1', contractId: CONTRACT })),
    rules: {
      add: vi.fn((_ctx, _name, signers: unknown[], policies: Map<string, unknown>) => {
        const signer = signers[0] as { tag: string; values: unknown[] };
        lastRule = {
          id: 7,
          context_type: { tag: 'CallContract', values: [CONFIG.usdcSac] },
          signers: [{ tag: signer.tag, values: signer.values }],
          policies: [...policies.keys()],
        };
        return Promise.resolve({ result: { id: 7 } });
      }),
      get: vi.fn(() =>
        lastRule === undefined
          ? Promise.reject(new Error('Failed to fetch context rule 7: Error(Contract, #3000)'))
          : Promise.resolve({ result: lastRule }),
      ),
      remove: vi.fn(() => {
        lastRule = undefined;
        return Promise.resolve({});
      }),
    },
    convertPolicyParams: vi.fn((_t, p: unknown) => p),
    signAndSubmitAdmin: vi.fn(() => Promise.resolve({ success: true as const, hash: HASH })),
    ...over,
  };
  const deps: PasskeyWalletDeps = {
    kit,
    keyStore,
    config: CONFIG,
    now: () => 1000,
    newId: () => 'abc123',
    store: {
      wallet: {
        get: () => Promise.resolve(wallet),
        set: (w) => {
          wallet = w;
          return Promise.resolve();
        },
      },
      devices: {
        put: (d) => {
          const i = devices.findIndex((x) => x.id === d.id);
          if (i === -1) devices.push(d);
          else devices[i] = d;
          return Promise.resolve();
        },
        list: () => Promise.resolve(devices),
      },
    },
  };
  return { deps, kit, keyStore, keys, devices, saved: () => wallet };
}

const rejects = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PennyError);
  expect((err as PennyError).code).toBe(code);
};

describe('create', () => {
  it('deploys with autoSubmit, saves the wallet, returns the deploy tx', async () => {
    const h = harness();
    const out = await createPasskeyWallet(h.deps).create('  Ada  ');
    expect(h.kit.createWallet).toHaveBeenCalledWith('Penny', 'Ada', { autoSubmit: true });
    expect(out.deployTx).toBe(HASH);
    expect(h.saved()).toEqual({ ...WALLET, createdAt: 1000 });
  });

  it('a failed or missing deploy saves nothing', async () => {
    for (const submitResult of [
      undefined,
      { success: false as const, error: new Error('relay refused') as never },
    ]) {
      const h = harness({
        createWallet: () =>
          Promise.resolve({
            rawResponse: {} as never,
            credentialId: 'c',
            publicKey: new Uint8Array(65),
            contractId: CONTRACT,
            ...(submitResult === undefined ? {} : { submitResult }),
          }),
      });
      await rejects(createPasskeyWallet(h.deps).create('Ada'), 'SETTLEMENT_FAILED');
      expect(h.saved()).toBeUndefined();
    }
  });

  it('a cancelled prompt is USER_REJECTED; other errors are NETWORK_ERROR', async () => {
    const cancelled = Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });
    await rejects(
      createPasskeyWallet(harness({ createWallet: () => Promise.reject(cancelled) }).deps).create(
        'Ada',
      ),
      'USER_REJECTED',
    );
    await rejects(
      createPasskeyWallet(
        harness({ createWallet: () => Promise.reject(new TypeError('fetch failed')) }).deps,
      ).create('Ada'),
      'NETWORK_ERROR',
    );
  });

  it.each([
    [SmartAccountErrorCode.WEBAUTHN_CANCELLED, 'USER_REJECTED'],
    [SmartAccountErrorCode.WEBAUTHN_NOT_SUPPORTED, 'INVALID_REQUEST'],
    [SmartAccountErrorCode.WEBAUTHN_REGISTRATION_FAILED, 'SIGNING_FAILED'],
  ] as const)('kit WebAuthnError %s becomes %s', async (kitCode, pennyCode) => {
    const h = harness({
      createWallet: () => Promise.reject(new WebAuthnError('passkey', kitCode)),
    });
    await rejects(createPasskeyWallet(h.deps).create('Ada'), pennyCode);
  });

  it('rejects an empty or too long name before any prompt', async () => {
    const h = harness();
    const w = createPasskeyWallet(h.deps);
    await rejects(w.create('   '), 'INVALID_REQUEST');
    // The browser refuses a passkey whose user ID is over 64 bytes, and the kit adds up to 37 to the name.
    await rejects(w.create('x'.repeat(25)), 'INVALID_REQUEST');
    await rejects(w.create('é'.repeat(13)), 'INVALID_REQUEST');
    expect(h.kit.createWallet).not.toHaveBeenCalled();
  });
});

describe('connect', () => {
  it('prompts, saves, and keeps the label of a known wallet', async () => {
    const h = harness({}, { wallet: WALLET });
    const wallet = await createPasskeyWallet(h.deps).connect();
    expect(h.kit.connectWallet).toHaveBeenCalledWith({ prompt: true });
    expect(wallet).toMatchObject({ contractId: CONTRACT, label: 'Ada', createdAt: 5 });
  });

  it('no wallet found is INVALID_REQUEST and saves nothing', async () => {
    const h = harness({ connectWallet: () => Promise.resolve(null) });
    await rejects(createPasskeyWallet(h.deps).connect(), 'INVALID_REQUEST');
    expect(h.saved()).toBeUndefined();
  });
});

const KEY = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : i));
const HANDOFF: WalletHandoff = {
  contractId: CONTRACT,
  credentialId: 'cred-1',
  publicKey: KEY,
  birthWasmHash: 'c'.repeat(64),
  creationTransactionHash: 'd'.repeat(64),
  creationLedger: 42,
};

function kitStorage(initial: StoredCredential[] = []) {
  const records = new Map(initial.map((c) => [c.credentialId, c]));
  return {
    records,
    get: vi.fn((id: string) => Promise.resolve(records.get(id) ?? null)),
    save: vi.fn((c: StoredCredential) => {
      records.set(c.credentialId, c);
      return Promise.resolve();
    }),
    delete: vi.fn((id: string) => {
      records.delete(id);
      return Promise.resolve();
    }),
  };
}

describe('wallet handoff (D26)', () => {
  const verified: StoredCredential = {
    credentialId: 'cred-1',
    publicKey: KEY,
    contractId: CONTRACT,
    createdAt: 1,
    deploymentStatus: 'deployed',
    birthWasmHash: 'c'.repeat(64),
    creationTransactionHash: 'd'.repeat(64),
    creationLedger: 42,
    birthConstructorArgsHash: 'e'.repeat(64),
  };

  it('exports the public birth facts this browser holds for its wallet', async () => {
    const h = harness({}, { wallet: WALLET });
    h.deps.kitStorage = kitStorage([verified]);
    expect(await createPasskeyWallet(h.deps).exportHandoff()).toEqual(HANDOFF);
  });

  it('cannot export without a wallet or without the creation record', async () => {
    const { creationLedger: _drop, ...withoutLedger } = verified;
    const none = harness();
    none.deps.kitStorage = kitStorage([verified]);
    await rejects(createPasskeyWallet(none.deps).exportHandoff(), 'INVALID_REQUEST');
    const noBirth = harness({}, { wallet: WALLET });
    noBirth.deps.kitStorage = kitStorage([withoutLedger]);
    await rejects(createPasskeyWallet(noBirth.deps).exportHandoff(), 'INVALID_REQUEST');
    const otherWallet = harness({}, { wallet: WALLET });
    otherWallet.deps.kitStorage = kitStorage([{ ...verified, contractId: 'COTHER' }]);
    await rejects(createPasskeyWallet(otherWallet.deps).exportHandoff(), 'INVALID_REQUEST');
  });

  it('stores an UNAPPROVED claim, then asks the kit for a fresh proof of exactly that credential', async () => {
    const h = harness();
    const storage = kitStorage();
    h.deps.kitStorage = storage;
    let claimAtConnect: StoredCredential | undefined;
    h.kit.connectWallet = vi.fn(() => {
      claimAtConnect = storage.records.get('cred-1');
      return Promise.resolve({ credentialId: 'cred-1', contractId: CONTRACT });
    });
    const wallet = await createPasskeyWallet(h.deps).connectFromHandoff(HANDOFF);
    expect(h.kit.connectWallet).toHaveBeenCalledWith({
      credentialId: 'cred-1',
      contractId: CONTRACT,
      fresh: true,
    });
    // No birthConstructorArgsHash: the kit must verify the birth on-chain itself.
    expect(claimAtConnect).toMatchObject({ contractId: CONTRACT, creationLedger: 42 });
    expect(claimAtConnect?.birthConstructorArgsHash).toBeUndefined();
    expect(wallet).toMatchObject({ contractId: CONTRACT, label: 'My wallet' });
    expect(h.saved()?.contractId).toBe(CONTRACT);
  });

  it('a claim the kit refuses is removed and nothing is saved', async () => {
    const h = harness({
      connectWallet: () =>
        Promise.reject(new WalletProvenanceError(CONTRACT, 'Birth verification failed')),
    });
    const storage = kitStorage();
    h.deps.kitStorage = storage;
    await rejects(createPasskeyWallet(h.deps).connectFromHandoff(HANDOFF), 'INVALID_REQUEST');
    expect(storage.records.size).toBe(0);
    expect(h.saved()).toBeUndefined();
  });

  it('a cancelled prompt or a different wallet also leaves nothing behind', async () => {
    const cancel = harness({
      connectWallet: () =>
        Promise.reject(new WebAuthnError('no', SmartAccountErrorCode.WEBAUTHN_CANCELLED)),
    });
    const s1 = kitStorage();
    cancel.deps.kitStorage = s1;
    await rejects(createPasskeyWallet(cancel.deps).connectFromHandoff(HANDOFF), 'USER_REJECTED');
    expect(s1.records.size).toBe(0);
    const other = harness({
      connectWallet: () => Promise.resolve({ credentialId: 'cred-1', contractId: 'COTHER' }),
    });
    const s2 = kitStorage();
    other.deps.kitStorage = s2;
    await rejects(createPasskeyWallet(other.deps).connectFromHandoff(HANDOFF), 'INVALID_REQUEST');
    expect(s2.records.size).toBe(0);
    expect(other.saved()).toBeUndefined();
  });

  it('never overwrites a record this browser already verified, and keeps it if the connect fails', async () => {
    const h = harness({ connectWallet: () => Promise.reject(new Error('rpc down')) });
    const storage = kitStorage([verified]);
    h.deps.kitStorage = storage;
    await rejects(
      createPasskeyWallet(h.deps).connectFromHandoff({ ...HANDOFF, creationLedger: 7 }),
      'NETWORK_ERROR',
    );
    expect(storage.save).not.toHaveBeenCalled();
    expect(storage.records.get('cred-1')).toEqual(verified);
  });
});

describe('addDevice', () => {
  const input = { surface: 'web' as const, label: 'This browser', capPerPeriod: 50_000_000n };

  it('adds the rule (USDC, this key, spending limit), checks it on-chain, saves the device', async () => {
    const h = harness({}, { wallet: WALLET });
    const { device, tx } = await createPasskeyWallet(h.deps).addDevice(input);
    expect(tx).toBe(HASH);
    expect(h.kit.rules.add).toHaveBeenCalledTimes(1);
    const [ctx, name, signers, policies] = vi.mocked(h.kit.rules.add).mock.calls[0] ?? [];
    expect(name).toBe('dev:web-abc123');
    expect(name?.length).toBeLessThanOrEqual(20);
    expect(ctx).toMatchObject({ tag: 'CallContract', values: [CONFIG.usdcSac] });
    const pk = h.keys.get('web-abc123') ?? '';
    expect(signers?.[0]).toMatchObject({ tag: 'External' });
    const signerKey = (signers?.[0] as unknown as { values: unknown[] }).values[1];
    expect(signerKey instanceof Uint8Array ? [...signerKey] : signerKey).toEqual([
      ...StrKey.decodeEd25519PublicKey(pk),
    ]);
    expect([...(policies?.keys() ?? [])]).toEqual([CONFIG.spendingLimitPolicy]);
    expect(h.kit.convertPolicyParams).toHaveBeenCalledWith('spending_limit', {
      spending_limit: 50_000_000n,
      period_ledgers: 17280,
    });
    expect(device).toEqual({
      id: 'web-abc123',
      walletId: WALLET.contractId,
      contextRuleId: 7,
      publicKey: pk,
      surface: 'web',
      label: 'This browser',
      capPerPeriod: 50_000_000n,
      periodSeconds: 86_400,
      siteBudgetPerDay: 10_000_000n,
      revoked: false,
      createdAt: 1000,
    });
    expect(h.devices).toEqual([device]);
  });

  it('the longest surface name still fits the 20-byte rule name', async () => {
    const h = harness({}, { wallet: WALLET });
    await createPasskeyWallet(h.deps).addDevice({ ...input, surface: 'extension' });
    const name = vi.mocked(h.kit.rules.add).mock.calls[0]?.[1] ?? '';
    expect(name).toBe('dev:extension-abc123');
    expect(name.length).toBe(20);
  });

  it('a rule that fails the on-chain check is not saved, and its key is removed', async () => {
    const h = harness(
      {
        rules: {
          add: () => Promise.resolve({ result: { id: 7 } }),
          remove: () => Promise.resolve({}),
          get: () =>
            Promise.resolve({
              result: {
                id: 7,
                context_type: { tag: 'CallContract', values: [CONFIG.usdcSac] },
                signers: [
                  { tag: 'External', values: [CONFIG.ed25519Verifier, new Uint8Array(32)] },
                ],
                policies: [CONFIG.spendingLimitPolicy],
              },
            }),
        },
      },
      { wallet: WALLET },
    );
    await rejects(createPasskeyWallet(h.deps).addDevice(input), 'SIGNING_FAILED');
    expect(h.devices).toEqual([]);
    expect(h.keyStore.remove).toHaveBeenCalledWith('web-abc123');
  });

  it('a failed submit saves nothing and removes the key', async () => {
    const h = harness(
      {
        signAndSubmitAdmin: () =>
          Promise.resolve({ success: false as const, error: new Error('sim failed') as never }),
      },
      { wallet: WALLET },
    );
    await rejects(createPasskeyWallet(h.deps).addDevice(input), 'SETTLEMENT_FAILED');
    expect(h.devices).toEqual([]);
    expect(h.keys.size).toBe(0);
  });

  it('a cancelled passkey prompt is USER_REJECTED and removes the key', async () => {
    const h = harness(
      {
        signAndSubmitAdmin: () =>
          Promise.reject(new WebAuthnError('no', SmartAccountErrorCode.WEBAUTHN_CANCELLED)),
      },
      { wallet: WALLET },
    );
    await rejects(createPasskeyWallet(h.deps).addDevice(input), 'USER_REJECTED');
    expect(h.keys.size).toBe(0);
  });

  it('needs a wallet and a positive limit, before any key or prompt', async () => {
    const none = harness();
    await rejects(createPasskeyWallet(none.deps).addDevice(input), 'INVALID_REQUEST');
    const zero = harness({}, { wallet: WALLET });
    await rejects(
      createPasskeyWallet(zero.deps).addDevice({ ...input, capPerPeriod: 0n }),
      'INVALID_REQUEST',
    );
    expect(none.keyStore.generate).not.toHaveBeenCalled();
    expect(zero.keyStore.generate).not.toHaveBeenCalled();
  });

  it('reconnects the kit first when it holds another wallet (or none)', async () => {
    const h = harness({ contractId: undefined }, { wallet: WALLET });
    await createPasskeyWallet(h.deps).addDevice(input);
    expect(h.kit.connectWallet).toHaveBeenCalledWith({ prompt: true });
  });

  it("refuses another wallet's passkey, or none, before touching any rule", async () => {
    for (const connected of [null, { credentialId: 'cred-2', contractId: 'COTHER' }]) {
      const h = harness(
        { contractId: undefined, connectWallet: () => Promise.resolve(connected) },
        { wallet: WALLET },
      );
      await rejects(createPasskeyWallet(h.deps).addDevice(input), 'INVALID_REQUEST');
      expect(h.kit.rules.add).not.toHaveBeenCalled();
      expect(h.devices).toEqual([]);
    }
  });

  it('a kit error while building the rule is a PennyError, and the key is removed', async () => {
    const h = harness({}, { wallet: WALLET });
    h.kit.rules.add = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
    await rejects(createPasskeyWallet(h.deps).addDevice(input), 'NETWORK_ERROR');
    expect(h.keys.size).toBe(0);
  });
});

describe('revokeDevice', () => {
  const paired = async () => {
    const h = harness({}, { wallet: WALLET });
    const { device } = await createPasskeyWallet(h.deps).addDevice({
      surface: 'web',
      label: 'This browser',
      capPerPeriod: 50_000_000n,
    });
    vi.mocked(h.kit.signAndSubmitAdmin).mockClear();
    return { h, device };
  };

  it('removes the rule with one admin signature, then marks the device revoked and drops its key', async () => {
    const { h, device } = await paired();
    const r = await createPasskeyWallet(h.deps).revokeDevice(device.id);
    expect(h.kit.rules.remove).toHaveBeenCalledWith(7);
    expect(h.kit.signAndSubmitAdmin).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ device: { ...device, revoked: true }, tx: HASH });
    expect(h.devices).toEqual([{ ...device, revoked: true }]);
    expect(h.keys.has(device.id)).toBe(false);
  });

  it("never touches a rule for another wallet's device", async () => {
    const { h, device } = await paired();
    h.devices[0] = { ...device, walletId: 'CANOTHER' };
    await rejects(createPasskeyWallet(h.deps).revokeDevice(device.id), 'INVALID_REQUEST');
    expect(h.kit.rules.remove).not.toHaveBeenCalled();
    expect(h.kit.signAndSubmitAdmin).not.toHaveBeenCalled();
    expect(h.devices[0].revoked).toBe(false);
    expect(h.keys.has(device.id)).toBe(true);
  });

  it('refuses unknown or already revoked devices without signing', async () => {
    const { h, device } = await paired();
    const w = createPasskeyWallet(h.deps);
    await rejects(w.revokeDevice('nope'), 'INVALID_REQUEST');
    await w.revokeDevice(device.id);
    vi.mocked(h.kit.signAndSubmitAdmin).mockClear();
    await rejects(w.revokeDevice(device.id), 'DEVICE_REVOKED');
    expect(h.kit.signAndSubmitAdmin).not.toHaveBeenCalled();
  });

  it('a failed submit or a rule still on-chain leaves the device and its key untouched', async () => {
    const { h, device } = await paired();
    vi.mocked(h.kit.signAndSubmitAdmin).mockResolvedValueOnce({
      success: false,
      error: new Error('boom') as never,
    });
    await rejects(createPasskeyWallet(h.deps).revokeDevice(device.id), 'SETTLEMENT_FAILED');
    expect(h.devices[0]?.revoked).toBe(false);
    expect(h.keys.has(device.id)).toBe(true);
    // The submit "succeeds" but the fake chain keeps the rule: the on-chain check must catch it.
    const kept = harness({}, { wallet: WALLET });
    const added = await createPasskeyWallet(kept.deps).addDevice({
      surface: 'web',
      label: 'x',
      capPerPeriod: 1n,
    });
    kept.kit.rules.remove = vi.fn(() => Promise.resolve({}));
    await rejects(
      createPasskeyWallet(kept.deps).revokeDevice(added.device.id),
      'SETTLEMENT_FAILED',
    );
    expect(kept.devices[0]?.revoked).toBe(false);
  });

  it('an unreadable chain is not proof: the device stays, and trying again finishes the revoke', async () => {
    const { h, device } = await paired();
    const read = vi.mocked(h.kit.rules.get);
    const rule = await h.kit.rules.get(7);
    read.mockResolvedValueOnce(rule).mockRejectedValueOnce(new TypeError('fetch failed'));
    const w = createPasskeyWallet(h.deps);
    await rejects(w.revokeDevice(device.id), 'NETWORK_ERROR');
    expect(h.devices[0]?.revoked).toBe(false);
    vi.mocked(h.kit.signAndSubmitAdmin).mockClear();
    // The rule did go away on-chain: no second transaction, just the local record.
    expect(await w.revokeDevice(device.id)).toEqual({ device: { ...device, revoked: true } });
    expect(h.kit.signAndSubmitAdmin).not.toHaveBeenCalled();
    expect(h.keys.has(device.id)).toBe(false);
  });

  it('a cancelled passkey prompt is USER_REJECTED', async () => {
    const { h, device } = await paired();
    vi.mocked(h.kit.signAndSubmitAdmin).mockRejectedValueOnce(
      new WebAuthnError('cancelled', SmartAccountErrorCode.WEBAUTHN_CANCELLED),
    );
    await rejects(createPasskeyWallet(h.deps).revokeDevice(device.id), 'USER_REJECTED');
    expect(h.devices[0]?.revoked).toBe(false);
  });
});

describe('approvePairing', () => {
  const req = (over: Partial<PairingRequest> = {}): PairingRequest => ({
    publicKey: Keypair.random().publicKey(),
    label: 'Chrome extension',
    surface: 'extension',
    capUsdc: '50000000',
    ...over,
  });

  it("adds a rule for the other device's key, saves it, and returns the callback to send back", async () => {
    const h = harness({}, { wallet: WALLET });
    const r = req();
    const out = await createPasskeyWallet(h.deps).approvePairing(r);
    const signer = vi.mocked(h.kit.rules.add).mock.calls[0]?.[2]?.[0] as unknown as {
      values: unknown[];
    };
    expect([...(signer.values[1] as Uint8Array)]).toEqual([
      ...StrKey.decodeEd25519PublicKey(r.publicKey),
    ]);
    expect(vi.mocked(h.kit.rules.add).mock.calls[0]?.[1]).toBe('dev:extension-abc123');
    expect(out.callback).toEqual({ contractId: CONTRACT, ruleId: 7 });
    expect(out.device).toMatchObject({
      publicKey: r.publicKey,
      surface: 'extension',
      capPerPeriod: 50_000_000n,
    });
    expect(h.devices).toHaveLength(1);
    expect(h.keyStore.generate).not.toHaveBeenCalled(); // the device keeps its own key
  });

  it('caps each surface at its default: == is fine, +1 is refused, and so are 0 and junk', async () => {
    const ok = harness({}, { wallet: WALLET });
    await createPasskeyWallet(ok.deps).approvePairing(req({ surface: 'cli', capUsdc: '10000000' }));
    for (const bad of [
      req({ surface: 'cli', capUsdc: '10000001' }),
      req({ capUsdc: '50000001' }),
      req({ capUsdc: '0' }),
      req({ capUsdc: '-5' }),
      req({ capUsdc: '1.5' }),
      req({ capUsdc: '99999999999999999999999' }),
    ]) {
      const h = harness({}, { wallet: WALLET });
      await rejects(createPasskeyWallet(h.deps).approvePairing(bad), 'INVALID_REQUEST');
      expect(h.kit.signAndSubmitAdmin).not.toHaveBeenCalled();
    }
  });

  it('refuses a key that is already paired, and needs a wallet', async () => {
    const h = harness({}, { wallet: WALLET });
    const r = req();
    const w = createPasskeyWallet(h.deps);
    await w.approvePairing(r);
    await rejects(w.approvePairing(r), 'INVALID_REQUEST');
    await rejects(createPasskeyWallet(harness().deps).approvePairing(req()), 'INVALID_REQUEST');
  });

  describe('with approved sellers', () => {
    const POLICY = StrKey.encodeContract(new Uint8Array(32).fill(6) as never);
    const sellers = [{ address: Keypair.random().publicKey(), name: 'shop.test' }];
    const terminal = (over: Partial<PairingRequest> = {}) =>
      req({ surface: 'cli', capUsdc: '10000000', sellers, ...over });
    const withPolicy = () => {
      const h = harness({}, { wallet: WALLET });
      h.deps.config = { ...CONFIG, siteBudgetPolicy: POLICY };
      return h;
    };

    it('puts our policy alone on the rule, and saves the list', async () => {
      const h = withPolicy();
      const { device } = await createPasskeyWallet(h.deps).approvePairing(terminal());
      const policies = vi.mocked(h.kit.rules.add).mock.calls[0]?.[3];
      expect([...(policies?.keys() ?? [])]).toEqual([POLICY]);
      expect(scValToNative(policies?.get(POLICY) as xdr.ScVal)).toEqual({
        default_limit: 0n,
        period_ledgers: 17280,
        sellers: { [sellers[0]?.address ?? '']: 10_000_000n },
      });
      expect(device).toMatchObject({ sellers, capPerPeriod: 10_000_000n });
    });

    it('shares the daily limit between several, and saves what they can take together', async () => {
      const h = withPolicy();
      const three = [1, 2, 3].map((n) => ({
        address: Keypair.random().publicKey(),
        name: `s${n}.test`,
      }));
      const { device } = await createPasskeyWallet(h.deps).approvePairing(
        terminal({ sellers: three }),
      );
      const params = vi.mocked(h.kit.rules.add).mock.calls[0]?.[3].get(POLICY) as xdr.ScVal;
      expect(scValToNative(params)).toMatchObject({
        sellers: Object.fromEntries(three.map((s) => [s.address, 3_300_000n])),
      });
      expect(device.capPerPeriod).toBe(9_900_000n);
    });

    it('does not trust its own submit: a rule that came back with another limit is not saved', async () => {
      const h = withPolicy();
      const read = vi.mocked(h.kit.rules.get);
      const add = vi.mocked(h.kit.rules.add).getMockImplementation();
      h.kit.rules.add = vi.fn(async (ctx, name, signers, policies) => {
        const added = await add?.(ctx, name, signers, policies);
        const { result } = await h.kit.rules.get(7);
        read.mockResolvedValue({
          result: { ...result, policies: [CONFIG.spendingLimitPolicy, POLICY] },
        } as never);
        return added as never;
      });
      await expect(createPasskeyWallet(h.deps).approvePairing(terminal())).rejects.toThrow(
        /added another limit/,
      );
      expect(h.devices).toHaveLength(0);
    });

    it('leaves the rule as before without a list', async () => {
      const h = withPolicy();
      const { sellers: _s, ...plain } = terminal();
      const { device } = await createPasskeyWallet(h.deps).approvePairing(plain);
      expect(vi.mocked(h.kit.rules.add).mock.calls[0]?.[3].size).toBe(1);
      expect(device).not.toHaveProperty('sellers');
    });

    it('never adds the device without the list it asked for', async () => {
      const none = harness({}, { wallet: WALLET }); // no policy contract configured
      const cases: [ReturnType<typeof harness>, PairingRequest][] = [
        [none, terminal()],
        [withPolicy(), terminal({ sellers: [] })],
        [withPolicy(), terminal({ sellers: [...sellers, ...sellers] })],
        [withPolicy(), terminal({ surface: 'extension' })],
        [withPolicy(), terminal({ capUsdc: '99999' })], // less than a cent
      ];
      for (const [h, r] of cases) {
        await rejects(createPasskeyWallet(h.deps).approvePairing(r), 'INVALID_REQUEST');
        expect(h.kit.rules.add).not.toHaveBeenCalled();
      }
    });
  });

  it('a rule that fails the on-chain check is not saved', async () => {
    const h = harness({}, { wallet: WALLET });
    h.kit.rules.get = vi.fn(() => Promise.reject(new Error('gone')));
    await expect(createPasskeyWallet(h.deps).approvePairing(req())).rejects.toBeInstanceOf(
      PennyError,
    );
    expect(h.devices).toHaveLength(0);
  });
});
