/**
 * Public API of @penny/core. Apps import ONLY from here.
 *
 * Roadmap: R3.17 · Design: project_structure.md §2
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

export * from './types.js';
export * from './errors.js';
export * from './money/amount.js';
export type { Platform } from './platform.js';
export type { Store, KeyStore } from './storage/types.js';
export type { ProtocolAdapter } from './protocols/types.js';
export { createPenny } from './penny.js';
