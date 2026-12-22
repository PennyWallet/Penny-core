import { describe, expect, it } from 'vitest';
import { filledSegments, SEGMENTS, spentPerMille } from './CapMeter.js';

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

describe('filledSegments', () => {
  it('shows nothing for zero, one block for any spending, and all blocks at the cap', () => {
    expect(SEGMENTS).toBe(20);
    expect(filledSegments(0)).toBe(0);
    expect(filledSegments(1)).toBe(1);
    expect(filledSegments(50)).toBe(1);
    expect(filledSegments(51)).toBe(2);
    expect(filledSegments(999)).toBe(20);
    expect(filledSegments(1000)).toBe(20);
    expect(filledSegments(-5)).toBe(0);
  });
});
