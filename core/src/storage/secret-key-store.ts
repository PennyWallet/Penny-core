/**
 * A KeyStore for surfaces without IndexedDB (the CLI): the key is kept as an `S…` secret in a vault the app
 * supplies (a 0600 file, or an environment variable from an agent's secret manager). Unlike the browser's
 * non-extractable keys, anyone who can read the vault can spend, up to this device's on-chain daily limit.
 * Signing is WebCrypto, as in the browser.
 *
 * Roadmap: R8.02 · Design: ARCHITECTURE.md §8.3
 */
import { StrKey } from '@stellar/stellar-sdk';
import { PennyError } from '../errors.js';
import type { KeyStore } from './types.js';

export interface SecretVault {
  get(deviceId: string): Promise<string | undefined>;
  set(deviceId: string, secret: string): Promise<void>;
  remove(deviceId: string): Promise<void>;
}

/** Everything before the 32-byte seed in a PKCS#8 Ed25519 key (RFC 8410): how WebCrypto imports one. */
const PKCS8_PREFIX = [
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

function base64UrlBytes(s: string | undefined): Uint8Array<ArrayBuffer> {
  if (s === undefined) throw new PennyError('SIGNING_FAILED', 'The device key could not be read');
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

export function createSecretKeyStore(
  vault: SecretVault,
  subtle: SubtleCrypto = crypto.subtle,
): KeyStore {
  const load = (secret: string): Promise<CryptoKey> => {
    if (!StrKey.isValidEd25519SecretSeed(secret))
      // Never echo the value.
      throw new PennyError('INVALID_REQUEST', 'The device secret is not a valid S… key');
    const seed = StrKey.decodeEd25519SecretSeed(secret);
    return subtle.importKey(
      'pkcs8',
      new Uint8Array([...PKCS8_PREFIX, ...seed]),
      { name: 'Ed25519' },
      true,
      ['sign'],
    );
  };
  return {
    /** A new key, or the vault's existing one (a secret supplied by the environment). */
    async generate(deviceId) {
      let secret = await vault.get(deviceId);
      if (secret === undefined) {
        const seed = crypto.getRandomValues(new Uint8Array(32));
        secret = StrKey.encodeEd25519SecretSeed(seed as never);
        await vault.set(deviceId, secret);
      }
      const jwk = await subtle.exportKey('jwk', await load(secret));
      return { publicKey: StrKey.encodeEd25519PublicKey(base64UrlBytes(jwk.x) as never) };
    },
    async sign(deviceId, payload) {
      const secret = await vault.get(deviceId);
      if (secret === undefined)
        throw new PennyError('DEVICE_REVOKED', `No key for device ${deviceId}`);
      return new Uint8Array(
        await subtle.sign({ name: 'Ed25519' }, await load(secret), new Uint8Array(payload)),
      );
    },
    remove: (deviceId) => vault.remove(deviceId),
  };
}
