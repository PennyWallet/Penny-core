/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.07 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('request validation', () => {
  it.todo('rejects zero, negative, too many decimals and absurd amounts (E5)');
  it.todo("rejects payment to the user's own wallet (E6)");
  it.todo('rejects an asset with the right code but wrong contract');
  it.todo('computes displayDomain with punycode for internationalized names (E13)');
  it.todo('uses the final URL origin after redirects (E9)');
});
