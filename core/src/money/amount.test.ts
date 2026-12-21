/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.02 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('parseAmount / serializeAmount / parseUsdc / formatUsdc', () => {
  it.todo('parses base-unit strings to bigint');
  it.todo('accepts zero');
  it.todo('rejects negatives, signs, decimals, whitespace and leading zeros');
  it.todo('rejects values over MAX_REQUEST_AMOUNT');
  it.todo('rejects non-numeric input');
  it.todo('parseUsdc accepts up to 7 decimals and rejects 8');
  it.todo('formatUsdc trims trailing zeros and keeps at least 2 decimals');
  it.todo('round-trips serializeAmount(parseAmount(s)) === s');
});
