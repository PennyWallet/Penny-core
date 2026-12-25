/**
 * Platform interface: everything environment-specific is injected (no DOM/Node imports in core).
 *
 * Roadmap: R3.17 · Design: ARCHITECTURE.md §6.8
 */

import type { KeyStore, Store } from './storage/types.js';

export interface Logger {
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

export interface Platform {
  store: Store;
  keyStore: KeyStore;
  logger: Logger;
  now(): number;
  /** Opens the PWA, e.g. for pairing. */
  openUrl(url: string): void;
  fetch: typeof fetch;
  /**
   * Runs `work` while nothing else sharing this store runs its own (the PWA can be open in several tabs). Absent
   * where only one process uses the store at a time (the extension's worker, the CLI behind its file lock).
   */
  exclusive?<T>(name: string, work: () => Promise<T>): Promise<T>;
}
