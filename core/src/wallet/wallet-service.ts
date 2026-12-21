/**
 * Wraps smart-account-kit. Read methods everywhere; admin methods (passkey) only in the PWA build.
 *
 * Roadmap: R3.15 · Req: W1–W3, L1, L4, L5 · Design: ARCHITECTURE.md §6.9
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { Amount, DeviceKey, Surface, WalletRecord } from '../types.js';

export interface WalletReader {
  balance(contractId: string): Promise<Amount>;
  listDevices(contractId: string): Promise<DeviceKey[]>;
}

/** PWA only: every method needs the passkey. */
export interface WalletAdmin extends WalletReader {
  create(label: string): Promise<WalletRecord>;
  connect(): Promise<WalletRecord>;
  addDevice(input: {
    publicKey: string;
    label: string;
    surface: Surface;
    capPerPeriod: Amount;
    periodSeconds: number;
  }): Promise<DeviceKey>;
  revokeDevice(deviceId: string): Promise<void>;
  setCap(deviceId: string, capPerPeriod: Amount): Promise<void>;
}
