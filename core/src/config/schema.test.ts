/**
 * Config schema: keys match the hub's .env.example; invalid values fail with the key named and no value echoed.
 *
 * Roadmap: R3.03
 */
import { describe, expect, it } from 'vitest';
// The hub's .env.example, read as text by Vite. It holds no secrets, only placeholders.
import envExample from '../../../../.env.example?raw';
import { configSchema, parseConfig, SERVER_ONLY_KEYS } from './schema.js';

const VALID = {
  NETWORK: 'stellar:testnet',
  RPC_URL: 'https://soroban-testnet.stellar.org',
  HORIZON_URL: 'https://horizon-testnet.stellar.org',
  INDEXER_URL: 'https://testnet.mercurydata.app/rest/smart-account-indexer',
  USDC_SAC: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  ACCOUNT_WASM_HASH: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  WEBAUTHN_VERIFIER: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
  ED25519_VERIFIER: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  SPENDING_LIMIT_POLICY: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
  SITE_BUDGET_POLICY: '',
  RELAYER_URL: 'http://localhost:8787/relay',
  PWA_ORIGIN: 'http://localhost:5173',
  MERCHANTS_ORIGIN: 'http://localhost:8787',
  EXTENSION_ID: '',
};

const message = (env: Record<string, string>): string => {
  try {
    parseConfig(env);
  } catch (e) {
    return (e as Error).message;
  }
  return '';
};

describe('config schema', () => {
  it('has exactly the keys of .env.example, minus the server-only ones', () => {
    const exampleKeys = envExample
      .split('\n')
      .map((l) => /^([A-Z][A-Z0-9_]*)=/.exec(l.trim())?.[1])
      .filter((k): k is string => k !== undefined);
    const coreKeys = Object.keys(configSchema.shape);
    expect([...coreKeys, ...SERVER_ONLY_KEYS].sort()).toEqual([...exampleKeys].sort());
  });

  it('parses a valid testnet config; empty optional keys become absent', () => {
    const c = parseConfig(VALID);
    expect(c.network).toBe('stellar:testnet');
    expect(c.usdcSac).toBe(VALID.USDC_SAC);
    expect(c.siteBudgetPolicy).toBeUndefined();
    expect(c.extensionId).toBeUndefined();
  });

  it('refuses any network but testnet', () => {
    expect(message({ ...VALID, NETWORK: 'stellar:pubnet' })).toContain('NETWORK');
  });

  it('names every invalid key and never echoes a value', () => {
    const m = message({
      ...VALID,
      USDC_SAC: 'GNOTACONTRACT',
      RPC_URL: 'ftp://x',
      ED25519_VERIFIER: '',
    });
    expect(m).toContain('USDC_SAC');
    expect(m).toContain('RPC_URL');
    expect(m).toContain('ED25519_VERIFIER');
    expect(m).not.toContain('GNOTACONTRACT');
  });

  it('requires a Horizon URL, so the x402 client never falls back to its own default (T26)', () => {
    const { HORIZON_URL: _omit, ...without } = VALID;
    expect(message(without)).toContain('HORIZON_URL');
    expect(message({ ...VALID, HORIZON_URL: 'ftp://x' })).toContain('HORIZON_URL');
    expect(parseConfig(VALID).horizonUrl).toBe('https://horizon-testnet.stellar.org');
  });

  it('requires the kit indexer URL, so a new browser can prove which wallet a passkey owns (T27)', () => {
    const { INDEXER_URL: _omit, ...without } = VALID;
    expect(message(without)).toContain('INDEXER_URL');
    expect(message({ ...VALID, INDEXER_URL: 'ftp://x' })).toContain('INDEXER_URL');
  });

  it('requires the asset identity as a contract ID and the issuer as an account ID', () => {
    expect(message({ ...VALID, USDC_SAC: VALID.USDC_ISSUER })).toContain('USDC_SAC');
    expect(message({ ...VALID, USDC_ISSUER: VALID.USDC_SAC })).toContain('USDC_ISSUER');
  });

  it('never parses secrets, even when present', () => {
    const c = parseConfig({ ...VALID, RELAYER_API_KEY: 'secret', FAUCET_SECRET: 'secret' });
    expect(JSON.stringify(c)).not.toContain('secret');
  });
});
