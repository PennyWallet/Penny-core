/**
 * Device signer: signs through the kit with a WebCrypto key, applies the stricter expiry, binds the
 * dev:<id> rule, and refuses a second signing session for the same request (sign once, D15).
 *
 * Roadmap: R3.11
 */
import { Address, Keypair, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_WASM_HASH_V080, TESTNET_PASSPHRASE, TESTNET_USDC } from '../config/networks.js';
import type { KeyStore } from '../storage/types.js';
import { createDeviceSigner } from './signer.js';

const WALLET = StrKey.encodeContract(new Uint8Array(32).fill(7) as never);
const VERIFIER = StrKey.encodeContract(new Uint8Array(32).fill(9) as never);
const MERCHANT = Keypair.random().publicKey();

/** An unsigned auth entry for USDC.transfer(wallet → merchant, 0.05), as simulation would return it. */
function unsignedEntry(): string {
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(TESTNET_USDC.contract).toScAddress(),
        functionName: 'transfer',
        args: [
          new Address(WALLET).toScVal(),
          new Address(MERCHANT).toScVal(),
          nativeToScVal(500_000n, { type: 'i128' }),
        ],
      }),
    ),
    subInvocations: [],
  });
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(WALLET).toScAddress(),
        nonce: xdr.Int64.fromString('42'),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: invocation,
  });
  return entry.toXDR('base64');
}

async function webCryptoKeyStore() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const digests: Uint8Array[] = [];
  const keyStore: KeyStore = {
    generate: () => Promise.reject(new Error('unused')),
    remove: () => Promise.resolve(),
    async sign(_id, payload) {
      digests.push(payload);
      return new Uint8Array(
        await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new Uint8Array(payload)),
      );
    },
  };
  return { keyStore, digests, pair, publicKey: StrKey.encodeEd25519PublicKey(raw as never) };
}

async function signer(ruleId = 3) {
  const ks = await webCryptoKeyStore();
  const s = createDeviceSigner({
    keyStore: ks.keyStore,
    deviceId: 'dev-ext',
    publicKey: ks.publicKey,
    contextRuleId: ruleId,
    ed25519Verifier: VERIFIER,
    accountWasmHash: ACCOUNT_WASM_HASH_V080,
    networkPassphrase: TESTNET_PASSPHRASE,
  });
  return { ...ks, s };
}

/** SDK 17 XDR exposes fields as properties (spike notes), so read them structurally. */
interface AddressCreds {
  signatureExpirationLedger: number;
  signature: { type: string };
}
const creds = (b64: string): AddressCreds =>
  (
    xdr.SorobanAuthorizationEntry.fromXDR(b64, 'base64') as unknown as {
      credentials: { address: AddressCreds };
    }
  ).credentials.address;

describe('device signer', () => {
  it('signs an auth entry with the device key through the kit', async () => {
    const { s, digests, pair } = await signer();
    const signed = await s.forRequest('req-1', 1_000).authorizeEntry(unsignedEntry());
    const c = creds(signed);
    expect(c.signatureExpirationLedger).toBe(1_000);
    expect(c.signature.type).not.toBe('scvVoid');

    // The kit asked for exactly one 32-byte digest, and the signature it stored verifies against our key.
    expect(digests).toHaveLength(1);
    expect(digests[0]?.length).toBe(32);
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'Ed25519' },
        pair.privateKey,
        new Uint8Array(digests[0] ?? []),
      ),
    );
    expect(
      await crypto.subtle.verify(
        { name: 'Ed25519' },
        pair.publicKey,
        sig,
        new Uint8Array(digests[0] ?? []),
      ),
    ).toBe(true);
  });

  it('uses the stricter of the library validUntil and the session expiry', async () => {
    const { s } = await signer();
    const session = s.forRequest('req-1', 1_000);
    expect(
      creds(await session.authorizeEntry(unsignedEntry(), 900)).signatureExpirationLedger,
    ).toBe(900);
    expect(
      creds(await session.authorizeEntry(unsignedEntry(), 5_000)).signatureExpirationLedger,
    ).toBe(1_000);
  });

  it('binds the dev:<id> context rule into the digest', async () => {
    const a = await signer(3);
    const b = await signer(4);
    await a.s.forRequest('r', 1_000).authorizeEntry(unsignedEntry());
    await b.s.forRequest('r', 1_000).authorizeEntry(unsignedEntry());
    expect(a.digests[0]).toHaveLength(32);
    expect(a.digests[0]).not.toEqual(b.digests[0]);
  });

  it('signing a request twice throws (sign once, D15)', async () => {
    const { s } = await signer();
    s.forRequest('req-1', 1_000);
    expect(s.hasSigned('req-1')).toBe(true);
    expect(() => s.forRequest('req-1', 1_000)).toThrow(
      expect.objectContaining({ code: 'SIGNING_FAILED' }) as Error,
    );
    expect(s.hasSigned('req-2')).toBe(false);
  });

  it('wraps a kit failure as SIGNING_FAILED', async () => {
    const { s } = await signer();
    await expect(s.forRequest('req-1', 1_000).authorizeEntry('not-xdr')).rejects.toMatchObject({
      code: 'SIGNING_FAILED',
    });
  });

  it('refuses an unknown account WASM or a malformed device key', async () => {
    const { keyStore, publicKey } = await webCryptoKeyStore();
    const base = {
      keyStore,
      deviceId: 'd',
      publicKey,
      contextRuleId: 1,
      ed25519Verifier: VERIFIER,
      accountWasmHash: ACCOUNT_WASM_HASH_V080,
      networkPassphrase: TESTNET_PASSPHRASE,
    };
    expect(() => createDeviceSigner({ ...base, accountWasmHash: '00'.repeat(32) })).toThrow(
      expect.objectContaining({ code: 'SIGNING_FAILED' }) as Error,
    );
    expect(() => createDeviceSigner({ ...base, publicKey: 'GBAD' })).toThrow(
      expect.objectContaining({ code: 'SIGNING_FAILED' }) as Error,
    );
  });
});
