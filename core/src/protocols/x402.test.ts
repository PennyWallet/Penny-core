/**
 * x402 adapter against responses recorded on testnet (test/fixtures, R2.08). Bad-input cases are derived
 * from the recording with the library's own encoder, so they keep the real wire format.
 *
 * Roadmap: R3.05, R3.04
 */
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@x402/core/http';
import { describe, expect, it } from 'vitest';
import { fixtureResponse, readFixture, toResponse } from '../../test/load-fixture.js';
import { TESTNET_USDC } from '../config/networks.js';
import { PennyError } from '../errors.js';
import type { SignedPayment } from '../types.js';
import { detectProtocol } from './registry.js';
import { createX402Adapter, type X402Raw } from './x402.js';

const NOW = 1_800_000_000_000;
const adapter = createX402Adapter({ now: () => NOW, newId: () => 'req-1' });
const FINAL_URL = 'http://localhost:8799/article?utm=secret#frag';
const MERCHANT = 'GAFDJKE6M6WVOE2UGX67EIIYP5HXL7625W5DIYXJTFKX7R4VQIF2YFVX';

/** The recorded 402, with its decoded requirements rewritten by `edit` and re-encoded by the library. */
function variant(edit: (required: Record<string, unknown>) => void): Response {
  const rec = readFixture('x402-v2-402.json');
  const header = rec.headers['payment-required'] ?? '';
  const required = decodePaymentRequiredHeader(header) as unknown as Record<string, unknown>;
  edit(required);
  return toResponse({
    ...rec,
    headers: { ...rec.headers, 'payment-required': encodePaymentRequiredHeader(required as never) },
  });
}
const accepts = (r: Record<string, unknown>) => r['accepts'] as Record<string, unknown>[];

async function expectCode(p: Promise<unknown>, code: string): Promise<PennyError> {
  const e = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(PennyError);
  expect((e as PennyError).code).toBe(code);
  return e as PennyError;
}

describe('x402 adapter (recorded fixtures)', () => {
  it('detects the recorded x402 v2 402 and not the MPP one', () => {
    expect(adapter.detect(fixtureResponse('x402-v2-402.json'))).toBe(true);
    expect(adapter.detect(fixtureResponse('mpp-charge-402.json'))).toBe(false);
    expect(adapter.detect(new Response('ok', { status: 200 }))).toBe(false);
  });

  it('parses the recorded 402 into a PaymentRequest', async () => {
    const req = await adapter.parse(fixtureResponse('x402-v2-402.json'), FINAL_URL);
    expect(req).toMatchObject({
      id: 'req-1',
      protocol: 'x402',
      network: 'stellar:testnet',
      origin: 'http://localhost:8799',
      resourceUrl: 'http://localhost:8799/article',
      displayDomain: 'localhost',
      amount: 500_000n,
      payTo: MERCHANT,
      timeoutSeconds: 300,
      description: 'Spike article',
      createdAt: NOW,
    });
    expect(req.asset.contract).toBe(TESTNET_USDC.contract);
    expect((req.raw as X402Raw).accepted.extra).toEqual({ areFeesSponsored: true });
    // E18: no query string or fragment survives.
    expect(req.resourceUrl).not.toContain('utm');
  });

  it('falls back to the v1 JSON body', async () => {
    const rec = readFixture('x402-v2-402.json');
    const v2 = decodePaymentRequiredHeader(
      rec.headers['payment-required'] ?? '',
    ) as unknown as Record<string, unknown>;
    const option = accepts(v2)[0] ?? {};
    const { amount, ...rest } = option;
    const v1 = {
      x402Version: 1,
      error: 'Payment required',
      accepts: [{ ...rest, maxAmountRequired: amount }],
    };
    const res = new Response(JSON.stringify(v1), {
      status: 402,
      headers: { 'content-type': 'application/json' },
    });
    expect(adapter.detect(res)).toBe(true);
    expect((await adapter.parse(res, FINAL_URL)).amount).toBe(500_000n);
  });

  it('selects the stellar:testnet USDC exact option among several', async () => {
    const res = variant((r) => {
      const real = accepts(r)[0] ?? {};
      r['accepts'] = [
        { ...real, network: 'eip155:8453', asset: '0xabc' },
        { ...real, scheme: 'upto' },
        { ...real, asset: 'CFAKEUSDCFAKEUSDCFAKEUSDCFAKEUSDCFAKEUSDCFAKEUSDCFAKEU' },
        real,
      ];
    });
    const req = await adapter.parse(res, FINAL_URL);
    expect(req.asset.contract).toBe(TESTNET_USDC.contract);
    expect((req.raw as X402Raw).accepted.scheme).toBe('exact');
  });

  it('returns NO_COMPATIBLE_OPTION listing what was offered (wrong network)', async () => {
    const res = variant((r) => {
      for (const o of accepts(r)) o['network'] = 'stellar:pubnet';
    });
    const e = await expectCode(adapter.parse(res, FINAL_URL), 'NO_COMPATIBLE_OPTION');
    expect(e.message).toContain('stellar:pubnet');
  });

  it('rejects a lookalike asset with the right code but another contract', async () => {
    const res = variant((r) => {
      for (const o of accepts(r)) o['asset'] = 'CFAKE';
    });
    await expectCode(adapter.parse(res, FINAL_URL), 'NO_COMPATIBLE_OPTION');
  });

  it('rejects a bad amount', async () => {
    for (const bad of ['0.05', '-1', '1e6', 'abc', '9'.repeat(30)]) {
      const res = variant((r) => {
        for (const o of accepts(r)) o['amount'] = bad;
      });
      await expectCode(adapter.parse(res, FINAL_URL), 'INVALID_REQUEST');
    }
  });

  it('rejects unreadable requirements', async () => {
    const res = new Response(null, {
      status: 402,
      headers: { 'PAYMENT-REQUIRED': 'not-base64-json' },
    });
    await expectCode(adapter.parse(res, FINAL_URL), 'INVALID_REQUEST');
  });

  it('buildRetry attaches the stored payment header and keeps the caller’s headers', () => {
    const signed: SignedPayment = {
      requestId: 'req-1',
      authEntriesXdr: [],
      retryHeaders: { 'PAYMENT-SIGNATURE': 'stored-payload' },
      deviceId: 'dev-web',
      signedAt: NOW,
      expiresAtLedger: 1,
    };
    const init = adapter.buildRetry({} as never, signed, {
      method: 'GET',
      headers: { accept: 'text/html' },
    });
    const headers = new Headers(init.headers);
    expect(headers.get('PAYMENT-SIGNATURE')).toBe('stored-payload');
    expect(headers.get('accept')).toBe('text/html');
    expect(init.method).toBe('GET');
  });

  it('parseReceipt reads the settlement tx hash from the recorded paid response', () => {
    expect(adapter.parseReceipt(fixtureResponse('x402-v2-paid-200.json'), {} as never)).toEqual({
      status: 'settled',
      txHash: 'd7de36f7d13a9d08a057aecd7ae5ad468fc60f30e228cbe202011e97e13ef9ed',
    });
  });

  it("parseReceipt names the official facilitator's refusal of our limit, as recorded", () => {
    expect(adapter.parseReceipt(fixtureResponse('x402-v2-paid-402.json'), {} as never)).toEqual({
      status: 'failed',
      failureReason: 'WALLET_NOT_ACCEPTED',
    });
  });

  it("parseReceipt knows only that facilitator's codes: any other second 402 is merchant-rejected", () => {
    const reason = (error: unknown) =>
      adapter.parseReceipt(
        variant((r) => {
          r['error'] = error;
        }),
        {} as never,
      ).failureReason;
    expect(reason('invalid_exact_stellar_payload_fee_exceeds_maximum')).toBe('FEE_TOO_HIGH');
    for (const other of [undefined, '', 'Payment required', '__proto__', 'constructor', 7])
      expect(reason(other)).toBe('MERCHANT_REJECTED');
    expect(adapter.parseReceipt(new Response('', { status: 402 }), {} as never)).toEqual({
      status: 'failed',
      failureReason: 'MERCHANT_REJECTED',
    });
  });

  it('parseReceipt leaves an unproven outcome as unknown', () => {
    expect(adapter.parseReceipt(new Response('ok', { status: 200 }), {} as never)).toEqual({
      status: 'unknown',
    });
  });
});

describe('detectProtocol', () => {
  it('returns the x402 adapter for the recorded 402', () => {
    expect(detectProtocol(fixtureResponse('x402-v2-402.json'), [adapter]).id).toBe('x402');
  });

  it('throws NOT_402 for other statuses and UNSUPPORTED_PROTOCOL for an MPP-only 402 (MPP is P1)', () => {
    expect(() => detectProtocol(new Response('ok'), [adapter])).toThrow(
      expect.objectContaining({ code: 'NOT_402' }) as Error,
    );
    expect(() => detectProtocol(fixtureResponse('mpp-charge-402.json'), [adapter])).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_PROTOCOL' }) as Error,
    );
  });
});
