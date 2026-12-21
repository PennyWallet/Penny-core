import { describe, expect, it } from 'vitest';
import { spentPerMille } from './CapMeter.js';

describe('spentPerMille', () => {
  it('is integer per-mille, clamped, and full when the cap is zero', () => {
    expect(spentPerMille(0n, 50_000_000n)).toBe(0);
    expect(spentPerMille(500_000n, 50_000_000n)).toBe(10);
    expect(spentPerMille(49_999_999n, 50_000_000n)).toBe(999);
    expect(spentPerMille(50_000_000n, 50_000_000n)).toBe(1000);
    expect(spentPerMille(60_000_000n, 50_000_000n)).toBe(1000);
    expect(spentPerMille(-1n, 50_000_000n)).toBe(0);
    expect(spentPerMille(1n, 0n)).toBe(1000);
  });
});
