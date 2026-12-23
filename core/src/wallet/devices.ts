/**
 * Which stored devices belong to the wallet in use. One browser can hold devices of several wallets (the user
 * connects another passkey, then maybe switches back). Rule IDs are only unique inside one wallet, so using
 * another wallet's device would sign for, read or revoke the wrong rule.
 *
 * Roadmap: R9.23 · Design: Decision.md D31
 */
import type { Store } from '../storage/types.js';
import type { DeviceKey, Surface } from '../types.js';

type DeviceStore = {
  wallet: Pick<Store['wallet'], 'get'>;
  devices: Pick<Store['devices'], 'list'>;
};

/** Devices of the current wallet, revoked ones included. Empty without a wallet. */
export async function walletDevices(store: DeviceStore): Promise<DeviceKey[]> {
  const wallet = await store.wallet.get();
  if (wallet === undefined) return [];
  return (await store.devices.list()).filter((d) => d.walletId === wallet.contractId);
}

/** The key this surface pays with: the current wallet's newest device that isn't revoked. */
export async function activeDevice(
  store: DeviceStore,
  surface: Surface,
): Promise<DeviceKey | undefined> {
  return (await walletDevices(store))
    .filter((d) => d.surface === surface && !d.revoked)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
}
