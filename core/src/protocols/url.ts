/**
 * URL parts for a payment request: origin (the key for site rules), the resource URL without query or
 * fragment (E18: never store query strings), and the display domain in punycode (E13, so a lookalike
 * internationalized name can't pose as a familiar one).
 *
 * Roadmap: R3.07 · Req: PAY2
 */
import { PennyError } from '../errors.js';

export interface OriginParts {
  origin: string;
  resourceUrl: string;
  displayDomain: string;
}

export function originParts(finalUrl: string): OriginParts {
  let url: URL;
  try {
    url = new URL(finalUrl);
  } catch (cause) {
    throw new PennyError('INVALID_REQUEST', 'Invalid resource URL', { cause });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new PennyError('INVALID_REQUEST', 'Only http(s) resources can be paid');
  }
  // WHATWG URL already returns the hostname in punycode (xn--…).
  return {
    origin: url.origin,
    resourceUrl: `${url.origin}${url.pathname}`,
    displayDomain: url.hostname,
  };
}
