import { SmartAccountErrorCode, WebAuthnError, type SmartAccountKit } from 'smart-account-kit';
import { describe, expect, it, vi } from 'vitest';
import { PennyError } from '../errors.js';
import type { WalletRecord } from '../types.js';
import { createPasskeyWallet, type OnboardingKit } from './passkey-wallet.js';

// The real kit must fit the seam (compile-time check).
const _fits = (kit: SmartAccountKit): OnboardingKit => kit;
void _fits;

const CONTRACT = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';
const HASH = 'a'.repeat(64);

function memoryWallet() {
  let saved: WalletRecord | undefined;
  return {
    wallet: {
      get: () => Promise.resolve(saved),
      set: (w: WalletRecord) => {
        saved = w;
        return Promise.resolve();
      },
    },
    saved: () => saved,
  };
}

function kit(over: Partial<OnboardingKit> = {}): OnboardingKit {
  return {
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
    ...over,
  };
}

const rejects = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PennyError);
  expect((err as PennyError).code).toBe(code);
};

describe('createPasskeyWallet', () => {
  it('create: deploys with autoSubmit, saves the wallet, returns the deploy tx', async () => {
    const store = memoryWallet();
    const k = kit();
    const out = await createPasskeyWallet({ kit: k, store, now: () => 1000 }).create('  Ada  ');
    expect(k.createWallet).toHaveBeenCalledWith('Penny', 'Ada', { autoSubmit: true });
    expect(out.deployTx).toBe(HASH);
    expect(store.saved()).toEqual({
      contractId: CONTRACT,
      credentialId: 'cred-1',
      network: 'stellar:testnet',
      label: 'Ada',
      createdAt: 1000,
    });
  });

  it('create: a failed or missing deploy saves nothing', async () => {
    for (const submitResult of [
      undefined,
      { success: false as const, error: new Error('relay refused') as never },
    ]) {
      const store = memoryWallet();
      const k = kit({
        createWallet: () =>
          Promise.resolve({
            rawResponse: {} as never,
            credentialId: 'c',
            publicKey: new Uint8Array(65),
            contractId: CONTRACT,
            ...(submitResult === undefined ? {} : { submitResult }),
          }),
      });
      await rejects(
        createPasskeyWallet({ kit: k, store, now: () => 1 }).create('Ada'),
        'SETTLEMENT_FAILED',
      );
      expect(store.saved()).toBeUndefined();
    }
  });

  it('create: a cancelled passkey prompt is USER_REJECTED; other errors are NETWORK_ERROR', async () => {
    const cancelled = Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });
    await rejects(
      createPasskeyWallet({
        kit: kit({ createWallet: () => Promise.reject(cancelled) }),
        store: memoryWallet(),
        now: () => 1,
      }).create('Ada'),
      'USER_REJECTED',
    );
    await rejects(
      createPasskeyWallet({
        kit: kit({ createWallet: () => Promise.reject(new TypeError('fetch failed')) }),
        store: memoryWallet(),
        now: () => 1,
      }).create('Ada'),
      'NETWORK_ERROR',
    );
  });

  it.each([
    [SmartAccountErrorCode.WEBAUTHN_CANCELLED, 'USER_REJECTED'],
    [SmartAccountErrorCode.WEBAUTHN_NOT_SUPPORTED, 'INVALID_REQUEST'],
    [SmartAccountErrorCode.WEBAUTHN_REGISTRATION_FAILED, 'SIGNING_FAILED'],
  ] as const)('create: kit WebAuthnError %s becomes %s', async (kitCode, pennyCode) => {
    const k = kit({ createWallet: () => Promise.reject(new WebAuthnError('passkey', kitCode)) });
    await rejects(
      createPasskeyWallet({ kit: k, store: memoryWallet(), now: () => 1 }).create('Ada'),
      pennyCode,
    );
  });

  it('create: rejects an empty or too long name before any prompt', async () => {
    const k = kit();
    const w = createPasskeyWallet({ kit: k, store: memoryWallet(), now: () => 1 });
    await rejects(w.create('   '), 'INVALID_REQUEST');
    await rejects(w.create('x'.repeat(65)), 'INVALID_REQUEST');
    expect(k.createWallet).not.toHaveBeenCalled();
  });

  it('connect: prompts, saves, and keeps the label of a known wallet', async () => {
    const store = memoryWallet();
    await store.wallet.set({
      contractId: CONTRACT,
      credentialId: 'cred-1',
      network: 'stellar:testnet',
      label: 'Ada',
      createdAt: 5,
    });
    const k = kit();
    const wallet = await createPasskeyWallet({ kit: k, store, now: () => 9 }).connect();
    expect(k.connectWallet).toHaveBeenCalledWith({ prompt: true });
    expect(wallet).toMatchObject({ contractId: CONTRACT, label: 'Ada', createdAt: 5 });
  });

  it('connect: no wallet found is INVALID_REQUEST and saves nothing', async () => {
    const store = memoryWallet();
    await rejects(
      createPasskeyWallet({
        kit: kit({ connectWallet: () => Promise.resolve(null) }),
        store,
        now: () => 1,
      }).connect(),
      'INVALID_REQUEST',
    );
    expect(store.saved()).toBeUndefined();
  });
});
