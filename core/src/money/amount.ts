/**
 * Money helpers. The ONLY place strings become amounts and back (Decision.md D8, Constraints.md §3.1).
 * No Number/parseFloat/parseInt/Math.round here (lint-enforced).
 *
 * Roadmap: R3.02 · Design: ARCHITECTURE.md §7.1
 * Status: drafted in the scaffold; tests pending (amount.test.ts).
 */
import type { Amount, AmountStr } from '../types.js';
import { PennyError } from '../errors.js';

export const USDC_DECIMALS = 7;
const SCALE = 10n ** BigInt(USDC_DECIMALS);
/** Sanity ceiling for any single payment request: 1,000 USDC. */
export const MAX_REQUEST_AMOUNT: Amount = 1_000n * SCALE;

const BASE_UNITS = /^(0|[1-9][0-9]*)$/;
const DECIMAL_USDC = /^(0|[1-9][0-9]*)(\.[0-9]{1,7})?$/;

/** Base-unit string → Amount. Rejects negatives, decimals, signs, whitespace and values over the ceiling. */
export function parseAmount(s: AmountStr, max: Amount = MAX_REQUEST_AMOUNT): Amount {
  if (!BASE_UNITS.test(s))
    throw new PennyError('INVALID_REQUEST', `Invalid amount: ${JSON.stringify(s)}`);
  const value = BigInt(s);
  if (value > max) throw new PennyError('INVALID_REQUEST', 'Amount exceeds the sanity ceiling');
  return value;
}

export function serializeAmount(a: Amount): AmountStr {
  if (a < 0n) throw new PennyError('INVALID_REQUEST', 'Negative amount');
  return a.toString();
}

/** Human input like "0.05" → base units. Max 7 decimals. For settings fields, never for protocol data. */
export function parseUsdc(input: string): Amount {
  const s = input.trim();
  const m = DECIMAL_USDC.exec(s);
  if (!m) throw new PennyError('INVALID_REQUEST', `Invalid USDC amount: ${JSON.stringify(input)}`);
  const whole = BigInt(m[1] ?? '0');
  const frac = (m[2] ?? '').slice(1).padEnd(USDC_DECIMALS, '0');
  return whole * SCALE + BigInt(frac === '' ? '0' : frac);
}

/** Base units → "0.05" (trailing zeros trimmed, at least 2 decimals). */
export function formatUsdc(a: Amount): string {
  const negative = a < 0n;
  const abs = negative ? -a : a;
  const whole = abs / SCALE;
  let frac = (abs % SCALE).toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}
