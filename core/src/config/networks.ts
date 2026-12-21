/**
 * Testnet constants. Editing needs the user's OK (Constraints.md §1.3).
 *
 * Roadmap: R3.03 · Req: D9, D17
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

import type { Asset, Network } from '../types.js';

export const TESTNET: Network = 'stellar:testnet';
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';

/** Testnet USDC. Assets are matched by `contract`, never by code. */
export const TESTNET_USDC: Asset = {
  code: 'USDC',
  issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  contract: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  decimals: 7,
};

/** OZ stellar-accounts v0.8.0 account WASM (smart-account-kit default). */
export const ACCOUNT_WASM_HASH_V080 =
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
