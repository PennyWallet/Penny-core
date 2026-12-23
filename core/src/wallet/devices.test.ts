import { describe, expect, it } from 'vitest';
import { DEVICE } from '../../test/devices.js';
import type { DeviceKey } from '../types.js';
import { activeDevice, walletDevices } from './devices.js';

const store = (contractId: string | undefined, devices: DeviceKey[]) => ({
  wallet: {
    get: () =>
      Promise.resolve(
        contractId === undefined
          ? undefined
          : { contractId, network: 'stellar:testnet' as const, label: 'Me', createdAt: 0 },
      ),
  },
  devices: { list: () => Promise.resolve(devices) },
});
const { walletId: _walletId, ...unowned } = DEVICE;
const a = { ...DEVICE, id: 'a', walletId: 'CA' };
const b = { ...DEVICE, id: 'b', walletId: 'CB' };

describe('devices of the current wallet', () => {
  it('never returns a device of another wallet, of no known wallet, or without a wallet', async () => {
    const all = [a, b, { ...unowned, id: 'old' }];
    expect(await walletDevices(store('CB', all))).toEqual([b]);
    expect(await activeDevice(store('CB', all), 'extension')).toEqual(b);
    expect(await activeDevice(store('CC', all), 'extension')).toBeUndefined();
    expect(await walletDevices(store(undefined, all))).toEqual([]);
  });

  it('picks the newest device of that surface that is not revoked', async () => {
    const newer = { ...a, id: 'newer', createdAt: 5 };
    const revoked = { ...a, id: 'revoked', createdAt: 9, revoked: true };
    const web = { ...a, id: 'web', createdAt: 9, surface: 'web' as const };
    const s = store('CA', [a, newer, revoked, web]);
    expect(await activeDevice(s, 'extension')).toEqual(newer);
    expect(await walletDevices(s)).toHaveLength(4);
  });
});
