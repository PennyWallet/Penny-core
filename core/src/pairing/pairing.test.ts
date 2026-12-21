/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.16 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('pairing', () => {
  it.todo('pairing code is 6 characters and stable for a key');
  it.todo('different keys give different codes');
  it.todo('approve URL carries data only in the fragment');
  it.todo('verifyPairing rejects a callback whose rule has a different signer');
  it.todo('verifyPairing rejects a missing rule');
});
