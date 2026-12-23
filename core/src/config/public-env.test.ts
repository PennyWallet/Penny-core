import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG_KEYS, publicEnv } from './public-env.js';
import { configSchema, SERVER_ONLY_KEYS } from './schema.js';

describe('publicEnv', () => {
  it('lists exactly the keys of core config schema', () => {
    expect([...PUBLIC_CONFIG_KEYS].sort()).toEqual(Object.keys(configSchema.shape).sort());
  });

  it('never passes a server-only key, even when present', () => {
    const all: Record<string, string> = { RPC_URL: 'https://rpc.example' };
    for (const key of SERVER_ONLY_KEYS) all[key] = 'secret-value';
    const out = publicEnv(all);
    expect(out).toEqual({ RPC_URL: 'https://rpc.example' });
    expect(JSON.stringify(out)).not.toContain('secret-value');
  });

  it('lets later sources override, but not with empty values', () => {
    const out = publicEnv(
      { PWA_ORIGIN: 'http://localhost:5173', RPC_URL: 'https://a.example' },
      { PWA_ORIGIN: '', RPC_URL: 'https://b.example' },
    );
    expect(out).toEqual({ PWA_ORIGIN: 'http://localhost:5173', RPC_URL: 'https://b.example' });
  });
});
