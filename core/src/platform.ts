/**
 * Platform interface: everything environment-specific is injected (no DOM/Node imports in core).
 *
 * Roadmap: R3.17 · Design: ARCHITECTURE.md §6.8
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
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
}
