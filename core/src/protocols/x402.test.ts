/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.05 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('x402 adapter (recorded fixtures)', () => {
  it.todo('detects an x402 v2 402');
  it.todo('falls back to the v1 JSON body');
  it.todo('selects the stellar:testnet USDC exact option');
  it.todo('returns NO_COMPATIBLE_OPTION listing what was offered');
  it.todo('buildRetry attaches the payment payload header');
  it.todo('parseReceipt reads the settlement tx hash');
});
