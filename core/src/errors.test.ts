/**
 * PennyError and the mapping of every code to one of the 5 user messages.
 *
 * Roadmap: R3.01
 */
import { describe, expect, it } from 'vitest';
import { PennyError, toUserMessage, type PennyErrorCode } from './errors.js';

describe('PennyError', () => {
  it('carries code, message, request ID and cause', () => {
    const cause = new Error('boom');
    const e = new PennyError('OVER_CAP', 'cap', { requestId: 'r1', cause });
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('PennyError');
    expect(e.code).toBe('OVER_CAP');
    expect(e.message).toBe('cap');
    expect(e.requestId).toBe('r1');
    expect(e.cause).toBe(cause);
  });

  it('defaults the message to the code', () => {
    expect(new PennyError('EXPIRED').message).toBe('EXPIRED');
  });
});

describe('toUserMessage', () => {
  const cases: Record<PennyErrorCode, string> = {
    INSUFFICIENT_FUNDS: 'Not enough money',
    OVER_CAP: 'Limit reached',
    SITE_BUDGET_EXCEEDED: 'Limit reached',
    SITE_MUTED: 'Limit reached',
    UNSUPPORTED_PROTOCOL: "This site can't be paid with Penny",
    NO_COMPATIBLE_OPTION: "This site can't be paid with Penny",
    UNSUPPORTED_METHOD: "This site can't be paid with Penny",
    UNSUPPORTED_ASSET: "This site can't be paid with Penny",
    WRONG_NETWORK: "This site can't be paid with Penny",
    INVALID_REQUEST: "This site can't be paid with Penny",
    SELF_PAYMENT: "This site can't be paid with Penny",
    WALLET_NOT_ACCEPTED: "This site can't be paid with Penny",
    FEE_TOO_HIGH: "This site can't be paid with Penny",
    EXPIRED: 'Payment expired, try again',
    PRICE_CHANGED: 'Payment expired, try again',
    NOT_402: 'Something went wrong',
    DEVICE_REVOKED: 'Something went wrong',
    USER_REJECTED: 'Something went wrong',
    SIGNING_FAILED: 'Something went wrong',
    SETTLEMENT_FAILED: 'Something went wrong',
    PAID_NOT_DELIVERED: 'Something went wrong',
    MERCHANT_REJECTED: 'Something went wrong',
    NETWORK_ERROR: 'Something went wrong',
  };

  it.each(Object.entries(cases))('%s → %s', (code, message) => {
    expect(toUserMessage(code as PennyErrorCode)).toBe(message);
  });

  it('only ever returns one of the 5 messages', () => {
    const allowed = new Set([
      'Not enough money',
      'Limit reached',
      "This site can't be paid with Penny",
      'Payment expired, try again',
      'Something went wrong',
    ]);
    for (const code of Object.keys(cases))
      expect(allowed.has(toUserMessage(code as PennyErrorCode))).toBe(true);
  });
});
