/**
 * Secret-backed device keys (CLI): the derived address matches the Stellar SDK's, signatures verify, a
 * supplied secret is reused, and a bad one is refused without being echoed.
 *
 * Roadmap: R8.02
 */
import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { createSecretKeyStore } from './secret-key-store.js';

function setup(initial: Record<string, string> = {}) {
  const secrets = new Map(Object.entries(initial));
  const keys = createSecretKeyStore({
    get: (id) => Promise.resolve(secrets.get(id)),
    set: (id, s) => Promise.resolve(void secrets.set(id, s)),
    remove: (id) => Promise.resolve(void secrets.delete(id)),
  });
  return { secrets, keys };
}

describe('secret key store', () => {
  it('generates a key whose address and signatures the Stellar SDK agrees with', async () => {
    const { keys, secrets } = setup();
    const { publicKey } = await keys.generate('cli-1');
    const pair = Keypair.fromSecret(secrets.get('cli-1') ?? '');
    expect(publicKey).toBe(pair.publicKey());
    const payload = new Uint8Array(32).fill(7);
    const signature = await keys.sign('cli-1', payload);
    expect(pair.verify(payload as never, signature as never)).toBe(true);
  });

  it('uses the secret the environment supplies instead of making one', async () => {
    const pair = Keypair.random();
    const { keys } = setup({ 'cli-1': pair.secret() });
    expect(await keys.generate('cli-1')).toEqual({ publicKey: pair.publicKey() });
  });

  it('refuses to sign without a key, or with a malformed one, and never repeats it', async () => {
    const { keys } = setup({ bad: 'SNOTAKEY' });
    await expect(keys.sign('none', new Uint8Array(1))).rejects.toMatchObject({
      code: 'DEVICE_REVOKED',
    });
    await expect(keys.sign('bad', new Uint8Array(1))).rejects.toThrow(/^(?!.*SNOTAKEY)/);
    await keys.remove('bad');
    await expect(keys.sign('bad', new Uint8Array(1))).rejects.toMatchObject({
      code: 'DEVICE_REVOKED',
    });
  });
});
