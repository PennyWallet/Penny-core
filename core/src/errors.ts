/**
 * PennyError and the codes every failure maps to. Core never throws anything else across a package boundary.
 *
 * Roadmap: R3.01 · Design: ARCHITECTURE.md §10
 */

export type PennyErrorCode =
  | 'NOT_402'
  | 'UNSUPPORTED_PROTOCOL'
  | 'NO_COMPATIBLE_OPTION'
  | 'UNSUPPORTED_METHOD'
  | 'INVALID_REQUEST'
  | 'WRONG_NETWORK'
  | 'UNSUPPORTED_ASSET'
  | 'EXPIRED'
  | 'SELF_PAYMENT'
  | 'DEVICE_REVOKED'
  | 'INSUFFICIENT_FUNDS'
  | 'OVER_CAP'
  | 'SITE_BUDGET_EXCEEDED'
  | 'SITE_MUTED'
  | 'USER_REJECTED'
  | 'PRICE_CHANGED'
  | 'SIGNING_FAILED'
  | 'SETTLEMENT_FAILED'
  | 'PAID_NOT_DELIVERED'
  | 'MERCHANT_REJECTED'
  /** The shop's payment service refuses this wallet's kind of on-chain limit (D48). */
  | 'WALLET_NOT_ACCEPTED'
  /** The shop's payment service won't pay what this payment costs in network fees. */
  | 'FEE_TOO_HIGH'
  | 'NETWORK_ERROR';

export class PennyError extends Error {
  readonly code: PennyErrorCode;
  readonly requestId: string | undefined;

  constructor(
    code: PennyErrorCode,
    message?: string,
    opts?: { requestId?: string; cause?: unknown },
  ) {
    super(message ?? code, opts?.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'PennyError';
    this.code = code;
    this.requestId = opts?.requestId;
  }
}

/** The 5 messages the UI shows (ARCHITECTURE.md §8.1). */
export type UserMessage =
  | 'Not enough money'
  | 'Limit reached'
  | "This site can't be paid with Penny"
  | 'Payment expired, try again'
  | 'Something went wrong';

export function toUserMessage(code: PennyErrorCode): UserMessage {
  switch (code) {
    case 'INSUFFICIENT_FUNDS':
      return 'Not enough money';
    case 'OVER_CAP':
    case 'SITE_BUDGET_EXCEEDED':
    case 'SITE_MUTED':
      return 'Limit reached';
    case 'UNSUPPORTED_PROTOCOL':
    case 'NO_COMPATIBLE_OPTION':
    case 'UNSUPPORTED_METHOD':
    case 'UNSUPPORTED_ASSET':
    case 'WRONG_NETWORK':
    case 'INVALID_REQUEST':
    case 'SELF_PAYMENT':
    case 'WALLET_NOT_ACCEPTED':
    case 'FEE_TOO_HIGH':
      return "This site can't be paid with Penny";
    case 'EXPIRED':
    case 'PRICE_CHANGED':
      return 'Payment expired, try again';
    default:
      return 'Something went wrong';
  }
}
