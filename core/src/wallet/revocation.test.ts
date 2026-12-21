import { describe, expect, it, vi } from 'vitest';
import { DEVICE } from '../../test/devices.js';
import { PennyError } from '../errors.js';
import type { OnChainRule } from '../pairing/pairing.js';
import type { DeviceKey } from '../types.js';
import { revokedOrSame } from './revocation.js';

// The message simulation gave for a revoked key on testnet (R5.08, R7.02).
const authRefused = () =>
  new PennyError('SIGNING_FAILED', 'Could not sign the payment', {
    requestId: 'r1',
    cause: new Error(
      'Stellar simulation failed with error message: HostError: Error(Auth, InvalidAction)',
    ),
  });
const RULE: OnChainRule = {
  id: DEVICE.contextRuleId,
  context_type: { tag: 'Default' },
  signers: [],
  policies: [],
};

function deps(rule: OnChainRule | undefined | Error) {
  const saved: DeviceKey[] = [];
  return {
    saved,
    d: {
      contractId: 'CWALLET',
      device: DEVICE,
      rules: {
        getRule: vi.fn(() =>
          rule instanceof Error ? Promise.reject(rule) : Promise.resolve(rule),
        ),
      },
      devices: { put: (x: DeviceKey) => (saved.push(x), Promise.resolve()) },
    },
  };
}

describe('revokedOrSame', () => {
  it('auth refused and the rule is gone on-chain: the device is marked revoked, DEVICE_REVOKED', async () => {
    const { d, saved } = deps(undefined);
    const out = await revokedOrSame(authRefused(), d);
    expect(out).toMatchObject({ code: 'DEVICE_REVOKED', requestId: 'r1' });
    expect((out as Error).message).toContain('disconnected');
    expect(d.rules.getRule).toHaveBeenCalledWith('CWALLET', DEVICE.contextRuleId);
    expect(saved).toEqual([{ ...DEVICE, revoked: true }]);
  });

  it('auth refused but the rule is still there (over the cap): the original error, nothing saved', async () => {
    const { d, saved } = deps(RULE);
    const e = authRefused();
    expect(await revokedOrSame(e, d)).toBe(e);
    expect(saved).toEqual([]);
  });

  it('the chain cannot be read: the original error, nothing saved', async () => {
    const { d, saved } = deps(new Error('rpc down'));
    const e = authRefused();
    expect(await revokedOrSame(e, d)).toBe(e);
    expect(saved).toEqual([]);
  });

  it('any other error is passed through without asking the chain', async () => {
    const { d } = deps(undefined);
    for (const e of [
      new PennyError('NETWORK_ERROR', 'down'),
      new PennyError('SIGNING_FAILED', 'x', { cause: new Error('Error(Contract, #3000)') }),
      new Error('Error(Auth, InvalidAction)'),
      'Error(Auth, InvalidAction)',
    ]) {
      expect(await revokedOrSame(e, d)).toBe(e);
    }
    expect(d.rules.getRule).not.toHaveBeenCalled();
  });
});
