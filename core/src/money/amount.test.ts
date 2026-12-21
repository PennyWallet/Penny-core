/**
 * Money helpers: zero, negative, too many decimals, very large values, non-numeric input.
 *
 * Roadmap: R3.02
 */
import { describe, expect, it } from 'vitest';
import { PennyError } from '../errors.js';
import {
  formatUsdc,
  MAX_REQUEST_AMOUNT,
  parseAmount,
  parseUsdc,
  serializeAmount,
} from './amount.js';

const invalid = (fn: () => unknown) => {
  expect(fn).toThrow(PennyError);
  try {
    fn();
  } catch (e) {
    expect((e as PennyError).code).toBe('INVALID_REQUEST');
  }
};

describe('parseAmount', () => {
  it('parses base-unit strings to bigint', () => {
    expect(parseAmount('500000')).toBe(500_000n);
  });

  it('accepts zero', () => {
    expect(parseAmount('0')).toBe(0n);
  });

  it('rejects negatives, signs, decimals, whitespace, exponents and leading zeros', () => {
    for (const s of ['-1', '+1', '1.5', '0.05', ' 1', '1 ', '1e7', '01', '00', ''])
      invalid(() => parseAmount(s));
  });

  it('rejects non-numeric input', () => {
    for (const s of ['abc', 'NaN', 'Infinity', '0x10', '１']) invalid(() => parseAmount(s));
  });

  it('accepts the ceiling exactly and rejects one base unit above it', () => {
    expect(parseAmount(MAX_REQUEST_AMOUNT.toString())).toBe(MAX_REQUEST_AMOUNT);
    invalid(() => parseAmount((MAX_REQUEST_AMOUNT + 1n).toString()));
  });

  it('rejects very large values without losing precision', () => {
    invalid(() => parseAmount('9'.repeat(40)));
    const huge = 10n ** 30n;
    expect(parseAmount(huge.toString(), huge)).toBe(huge);
  });
});

describe('serializeAmount', () => {
  it('round-trips with parseAmount', () => {
    for (const s of ['0', '1', '500000', '10000000000'])
      expect(serializeAmount(parseAmount(s))).toBe(s);
  });

  it('rejects negatives', () => {
    invalid(() => serializeAmount(-1n));
  });

  it('keeps precision beyond Number.MAX_SAFE_INTEGER', () => {
    const big = 2n ** 64n + 1n;
    expect(serializeAmount(big)).toBe('18446744073709551617');
  });
});

describe('parseUsdc', () => {
  it('converts decimal USDC to base units', () => {
    expect(parseUsdc('0.05')).toBe(500_000n);
    expect(parseUsdc('1')).toBe(10_000_000n);
    expect(parseUsdc(' 2.5 ')).toBe(25_000_000n);
  });

  it('accepts zero and up to 7 decimals', () => {
    expect(parseUsdc('0')).toBe(0n);
    expect(parseUsdc('0.0000001')).toBe(1n);
  });

  it('rejects 8 decimals, negatives and non-numeric input', () => {
    for (const s of ['0.00000001', '-1', '1.', '.5', 'abc', '1,5', '']) invalid(() => parseUsdc(s));
  });
});

describe('formatUsdc', () => {
  it('trims trailing zeros and keeps at least 2 decimals', () => {
    expect(formatUsdc(500_000n)).toBe('0.05');
    expect(formatUsdc(10_000_000n)).toBe('1.00');
    expect(formatUsdc(0n)).toBe('0.00');
    expect(formatUsdc(1n)).toBe('0.0000001');
    expect(formatUsdc(12_345_678n)).toBe('1.2345678');
  });

  it('formats negatives and very large values exactly', () => {
    expect(formatUsdc(-500_000n)).toBe('-0.05');
    expect(formatUsdc(10n ** 25n)).toBe('1000000000000000000.00');
  });
});
