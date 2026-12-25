/**
 * MPP charge adapter against the challenge recorded on testnet (test/fixtures, R2.08). Other cases are
 * derived from that recording with the library's own encoder, so they keep the real wire format.
 *
 * Roadmap: R3.06, R3.04
 */
import { Challenge, Receipt as MppReceipt } from 'mppx';
import { describe, expect, it } from 'vitest';
import { fixtureResponse, readFixture, toResponse } from '../../test/load-fixture.js';
import { TESTNET_USDC } from '../config/networks.js';
import { PennyError } from '../errors.js';
import type { PaymentRequest, SignedPayment } from '../types.js';
import { createMppPaymentBuilder } from './mpp-payment.js';
import { createMppAdapter, type MppRaw } from './mpp.js';
import { detectProtocol } from './registry.js';
import { createX402Adapter } from './x402.js';

const EXPIRES = Date.parse('2026-12-21T12:58:26.493Z');
const NOW = EXPIRES - 299_500;
const opts = { now: () => NOW, newId: () => 'req-1' };
const adapter = createMppAdapter(opts);
const FINAL_URL = 'http://localhost:8799/ai/answer?q=secret#frag';
const MERCHANT = 'GAFDJKE6M6WVOE2UGX67EIIYP5HXL7625W5DIYXJTFKX7R4VQIF2YFVX';
const recorded = Challenge.fromResponse(fixtureResponse('mpp-charge-402.json'));

type Loose = Challenge.Challenge<Record<string, unknown>>;
function variant(...edits: Array<(c: Loose) => void>): Response {
  const headers = edits.map((edit) => {
    const c = structuredClone(recorded) as Loose;
    edit(c);
    return Challenge.serialize(c);
  });
  const rec = readFixture('mpp-charge-402.json');
  return toResponse({
    ...rec,
    headers: { ...rec.headers, 'www-authenticate': headers.join(', ') },
  });
}
const details = (c: Loose) => c.request['methodDetails'] as Record<string, unknown>;
const codeOf = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e instanceof PennyError ? e.code : 'not a PennyError'),
  );
const signed: SignedPayment = {
  requestId: 'req-1',
  authEntriesXdr: ['x'],
  retryHeaders: { Authorization: 'Payment stored' },
  deviceId: 'd',
  signedAt: NOW,
  expiresAtLedger: 1,
};

describe('MPP charge adapter (recorded fixtures)', () => {
  it('detects a WWW-Authenticate Payment challenge, and leaves x402 to its own adapter', () => {
    const adapters = [createX402Adapter(opts), adapter];
    expect(detectProtocol(fixtureResponse('mpp-charge-402.json'), adapters).id).toBe('mpp');
    expect(detectProtocol(fixtureResponse('x402-v2-402.json'), adapters).id).toBe('x402');
    expect(adapter.detect(new Response(null, { status: 200 }))).toBe(false);
    const basic = new Response(null, {
      status: 402,
      headers: { 'WWW-Authenticate': 'Basic realm="payment area"' },
    });
    expect(adapter.detect(basic)).toBe(false);
  });

  it('parses the recorded charge into a PaymentRequest', async () => {
    const req = await adapter.parse(fixtureResponse('mpp-charge-402.json'), FINAL_URL);
    expect(req).toMatchObject({
      id: 'req-1',
      protocol: 'mpp',
      network: 'stellar:testnet',
      origin: 'http://localhost:8799',
      resourceUrl: 'http://localhost:8799/ai/answer',
      amount: 200_000n,
      payTo: MERCHANT,
      description: 'Spike AI answer',
      expiresAt: EXPIRES,
      timeoutSeconds: 299,
    });
    expect(req.asset.contract).toBe(TESTNET_USDC.contract);
    // The server checks its own signature over the challenge, so it must go back unchanged.
    expect((req.raw as MppRaw).challenge).toEqual(recorded);
  });

  it('selects the Stellar USDC charge among several challenges', async () => {
    const res = variant(
      (c) => (c.method = 'tempo'),
      (c) => (c.intent = 'session'),
      (c) => (c.request['currency'] = 'CFAKE'),
      (c) => (c.description = 'the right one'),
    );
    expect((await adapter.parse(res, FINAL_URL)).description).toBe('the right one');
  });

  it.each<[string, (c: Loose) => void]>([
    ['mainnet', (c) => (details(c)['network'] = 'stellar:pubnet')],
    ['a lookalike asset', (c) => (c.request['currency'] = 'CFAKE')],
    ['a charge whose fee Penny would have to pay', (c) => delete details(c)['feePayer']],
    ['push mode only', (c) => (details(c)['credentialTypes'] = ['signedHash'])],
    ['no method details', (c) => delete c.request['methodDetails']],
    ['another method', (c) => (c.method = 'tempo')],
  ])('refuses %s', async (_name, edit) => {
    expect(await codeOf(adapter.parse(variant(edit), FINAL_URL))).toBe('NO_COMPATIBLE_OPTION');
  });

  it('refuses a bad amount and an unreadable challenge', async () => {
    for (const bad of ['0.02', '-1', '1e6', 'abc', '9'.repeat(30)]) {
      const res = variant((c) => (c.request['amount'] = bad));
      expect(await codeOf(adapter.parse(res, FINAL_URL)), bad).toBe('INVALID_REQUEST');
    }
    const broken = new Response(null, {
      status: 402,
      headers: { 'WWW-Authenticate': 'Payment id="x", request="%%%"' },
    });
    expect(await codeOf(adapter.parse(broken, FINAL_URL))).toBe('INVALID_REQUEST');
  });

  it('buildRetry attaches the stored Authorization credential and keeps other headers', () => {
    const init = adapter.buildRetry({} as PaymentRequest, signed, { headers: { Accept: 'a/b' } });
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Payment stored');
    expect(headers.get('Accept')).toBe('a/b');
  });

  it('parseReceipt reads Payment-Receipt', () => {
    const req = {} as PaymentRequest;
    const receipt = (reference: string) =>
      MppReceipt.serialize({
        method: 'stellar',
        reference,
        status: 'success',
        timestamp: new Date(NOW).toISOString(),
      });
    const answer = (status: number, value?: string) =>
      new Response(null, {
        status,
        headers: value === undefined ? {} : { 'Payment-Receipt': value },
      });
    const hash = 'ab'.repeat(32);
    expect(adapter.parseReceipt(answer(200, receipt(hash)), req)).toEqual({
      status: 'settled',
      txHash: hash,
    });
    expect(adapter.parseReceipt(answer(500, receipt(hash)), req).status).toBe('paid_not_delivered');
    expect(adapter.parseReceipt(answer(200, receipt('not-a-hash')), req)).toEqual({
      status: 'settled',
    });
    expect(adapter.parseReceipt(answer(200, 'junk'), req)).toEqual({ status: 'unknown' });
    expect(adapter.parseReceipt(answer(402), req)).toEqual({
      status: 'failed',
      failureReason: 'MERCHANT_REJECTED',
    });
    // A shop that says nothing, or 502 for "sent, not confirmed": looked up on-chain later.
    expect(adapter.parseReceipt(answer(200), req)).toEqual({ status: 'unknown' });
    expect(adapter.parseReceipt(answer(502), req)).toEqual({ status: 'unknown' });
  });
});

describe('MPP payment builder', () => {
  const session = {
    expiresAtLedger: 1,
    authorizeEntry: () => Promise.reject(new Error('must not sign')),
  };
  const build = createMppPaymentBuilder({
    walletContractId: 'C',
    rpcUrl: 'http://127.0.0.1:1',
    horizonUrl: 'http://127.0.0.1:1',
    now: () => EXPIRES,
  });

  it('never signs an offer that expired during the approval', async () => {
    const req = await adapter.parse(fixtureResponse('mpp-charge-402.json'), FINAL_URL);
    expect(await codeOf(build(req, session))).toBe('EXPIRED');
  });

  it('refuses a request from another protocol', async () => {
    const req = await createX402Adapter(opts).parse(fixtureResponse('x402-v2-402.json'), FINAL_URL);
    expect(await codeOf(build(req, session))).toBe('UNSUPPORTED_PROTOCOL');
  });
});
