import { describe, expect, it } from 'vitest';
import { timeAgo } from './time.js';

describe('timeAgo', () => {
  it('picks the unit by distance', () => {
    const now = 1_000_000_000;
    expect(timeAgo(now - 5_000, now)).toBe('5 seconds ago');
    expect(timeAgo(now - 120_000, now)).toBe('2 minutes ago');
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(timeAgo(now - 86_400_000, now)).toBe('yesterday');
  });
});
