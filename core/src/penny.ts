/**
 * createPenny(platform, config) → { fetch, wallet, pairing, receipts }.
 *
 * Roadmap: R3.17 · Design: ARCHITECTURE.md §6.1
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { Platform } from './platform.js';
import type { PennyConfig } from './config/schema.js';
import { notImplemented } from './errors.js';

export interface Penny {
  /** The whole payment pipeline. GET only for the extension's page-load flow. */
  fetch(
    url: string,
    init: RequestInit | undefined,
    opts: import('./pipeline/fetch.js').PennyFetchOptions,
  ): Promise<Response>;
}

export function createPenny(_platform: Platform, _config: PennyConfig): Penny {
  return notImplemented('R3.17');
}
