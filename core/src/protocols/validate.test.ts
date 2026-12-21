/**
 * Request validation: E5 amounts, E6 self-payment, D9 asset by contract, network, E9 final URL, E13 punycode.
 *
 * Roadmap: R3.07
 */
import { describe, expect, it } from 'vitest';
import { TESTNET_USDC } from '../config/networks.js';
import { MAX_REQUEST_AMOUNT } from '../money/amount.js';
import type { PaymentRequest, WalletRecord } from '../types.js';
import { originParts } from './url.js';
import { validateRequest } from './validate.js';

const WALLET: WalletRecord = {
  contractId: 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP',
  network: 'stellar:testnet',
  label: 'Test',
  createdAt: 0,
};
const MERCHANT = 'GAFDJKE6M6WVOE2UGX67EIIYP5HXL7625W5DIYXJTFKX7R4VQIF2YFVX';

function req(over: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    id: 'r1',
    protocol: 'x402',
    network: 'stellar:testnet',
    resourceUrl: 'https://shop.test/article',
    origin: 'https://shop.test',
    displayDomain: 'shop.test',
    asset: TESTNET_USDC,
    amount: 500_000n,
    payTo: MERCHANT,
    raw: null,
    createdAt: 0,
    ...over,
  };
}

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as { code: string }).code;
  }
  return 'none';
};

describe('request validation', () => {
  it('accepts a well-formed request', () => {
    expect(validateRequest(req(), WALLET).amount).toBe(500_000n);
  });

  it('rejects zero, negative and absurd amounts (E5), accepting the ceiling exactly', () => {
    expect(code(() => validateRequest(req({ amount: 0n }), WALLET))).toBe('INVALID_REQUEST');
    expect(code(() => validateRequest(req({ amount: -1n }), WALLET))).toBe('INVALID_REQUEST');
    expect(code(() => validateRequest(req({ amount: MAX_REQUEST_AMOUNT + 1n }), WALLET))).toBe(
      'INVALID_REQUEST',
    );
    expect(validateRequest(req({ amount: MAX_REQUEST_AMOUNT }), WALLET).amount).toBe(
      MAX_REQUEST_AMOUNT,
    );
    expect(validateRequest(req({ amount: 1n }), WALLET).amount).toBe(1n);
  });

  it('accepts G and C payees and rejects malformed ones', () => {
    expect(validateRequest(req({ payTo: TESTNET_USDC.contract }), WALLET).payTo).toBe(
      TESTNET_USDC.contract,
    );
    for (const bad of ['', 'GABC', MERCHANT.toLowerCase(), `${MERCHANT}X`, 'SBAD']) {
      expect(code(() => validateRequest(req({ payTo: bad }), WALLET))).toBe('INVALID_REQUEST');
    }
  });

  it("rejects payment to the user's own wallet (E6)", () => {
    expect(code(() => validateRequest(req({ payTo: WALLET.contractId }), WALLET))).toBe(
      'SELF_PAYMENT',
    );
  });

  it('rejects another network', () => {
    expect(code(() => validateRequest(req({ network: 'stellar:pubnet' }), WALLET))).toBe(
      'WRONG_NETWORK',
    );
  });

  it('rejects an asset with the right code but wrong contract (D9)', () => {
    const fake = { ...TESTNET_USDC, contract: 'CFAKE' };
    expect(code(() => validateRequest(req({ asset: fake }), WALLET))).toBe('UNSUPPORTED_ASSET');
  });

  it('uses the final URL: an origin that does not match it is refused (E9)', () => {
    expect(code(() => validateRequest(req({ origin: 'https://other.test' }), WALLET))).toBe(
      'INVALID_REQUEST',
    );
    expect(code(() => validateRequest(req({ displayDomain: 'bank.test' }), WALLET))).toBe(
      'INVALID_REQUEST',
    );
  });

  it('strips query strings and fragments from the stored URL (E18)', () => {
    const r = req({ resourceUrl: 'https://shop.test/article?token=abc#x' });
    expect(validateRequest(r, WALLET).resourceUrl).toBe('https://shop.test/article');
  });
});

describe('originParts', () => {
  it('computes displayDomain with punycode for internationalized names (E13)', () => {
    const p = originParts('https://päypal.example/pay?x=1');
    expect(p.displayDomain).toBe('xn--pypal-gra.example');
    expect(p.origin).toBe('https://xn--pypal-gra.example');
    expect(p.resourceUrl).toBe('https://xn--pypal-gra.example/pay');
  });

  it('rejects non-http(s) and unparseable URLs', () => {
    expect(code(() => originParts('javascript:alert(1)'))).toBe('INVALID_REQUEST');
    expect(code(() => originParts('not a url'))).toBe('INVALID_REQUEST');
  });
});
