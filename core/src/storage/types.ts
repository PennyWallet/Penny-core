/**
 * Store and KeyStore interfaces. Amounts cross this boundary as AmountStr (Decision.md D8).
 *
 * Roadmap: R3.14 · Req: H1, H3 · Design: ARCHITECTURE.md §7.2
 */

import type { DeviceKey, EpochMs, Receipt, Settings, SiteRule, WalletRecord } from '../types.js';

export interface Store {
  receipts: {
    put(receipt: Receipt): Promise<void>;
    get(id: string): Promise<Receipt | undefined>;
    list(opts?: { limit?: number; origin?: string }): Promise<Receipt[]>;
    inFlight(): Promise<Receipt[]>;
    /** Deletes failed payments and finished ones made up to `before` (default: all). In-flight ones stay. */
    clearHistory(before?: EpochMs): Promise<void>;
  };
  devices: {
    put(device: DeviceKey): Promise<void>;
    list(): Promise<DeviceKey[]>;
  };
  wallet: { get(): Promise<WalletRecord | undefined>; set(w: WalletRecord): Promise<void> };
  settings: { get(): Promise<Settings>; set(s: Settings): Promise<void> };
  siteRules: {
    get(origin: string): Promise<SiteRule | undefined>;
    put(rule: SiteRule): Promise<void>;
    list(): Promise<SiteRule[]>;
  };
}

/** Device private keys never leave this interface. */
export interface KeyStore {
  generate(deviceId: string): Promise<{ publicKey: string }>;
  sign(deviceId: string, payload: Uint8Array): Promise<Uint8Array>;
  remove(deviceId: string): Promise<void>;
}
