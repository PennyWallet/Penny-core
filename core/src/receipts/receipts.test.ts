/**
 * Receipt state machine: every allowed transition, every forbidden one, final states, signed-payload
 * lifetime, startup reconciliation, and no query strings stored.
 *
 * Roadmap: R3.12
 */
import { describe, expect, it } from 'vitest';
import { TESTNET_USDC } from '../config/networks.js';
import type { PaymentRequest, Receipt, ReceiptStatus, SignedPayment } from '../types.js';
import {
  createReceipt,
  IN_FLIGHT_STATUSES,
  isFinal,
  RECEIPT_TRANSITIONS,
  RECHECK_WINDOW_MS,
  recheckUnknown,
  reconcileOnStartup,
  transition,
  type ChainOutcome,
} from './receipts.js';

const NOW = 1_800_000_000_000;
const ALL: ReceiptStatus[] = [
  'queued',
  'signing',
  'submitted',
  'settled',
  'paid_not_delivered',
  'failed',
  'unknown',
];

const request: PaymentRequest = {
  id: 'r1',
  protocol: 'x402',
  network: 'stellar:testnet',
  resourceUrl: 'https://shop.test/article/42',
  origin: 'https://shop.test',
  displayDomain: 'shop.test',
  asset: TESTNET_USDC,
  amount: 500_000n,
  payTo: 'GMERCHANT',
  raw: null,
  createdAt: NOW,
};
const signed: SignedPayment = {
  requestId: 'r1',
  authEntriesXdr: ['AAAA'],
  retryHeaders: { 'PAYMENT-SIGNATURE': 'p' },
  deviceId: 'dev',
  signedAt: NOW,
  expiresAtLedger: 100,
};
const base = createReceipt(request, 'dev', 'web', NOW);
const at = (status: ReceiptStatus, over: Partial<Receipt> = {}): Receipt => ({
  ...base,
  status,
  ...over,
});

describe('receipt state machine', () => {
  it('allows every transition in RECEIPT_TRANSITIONS', () => {
    for (const from of ALL) {
      for (const to of RECEIPT_TRANSITIONS[from])
        expect(transition(at(from), to, NOW).status).toBe(to);
    }
  });

  it('rejects every other transition', () => {
    for (const from of ALL) {
      for (const to of ALL.filter((t) => !RECEIPT_TRANSITIONS[from].includes(t))) {
        expect(() => transition(at(from), to, NOW)).toThrow(/Illegal receipt transition/);
      }
    }
  });

  it('final states have no outgoing transitions', () => {
    for (const s of ['settled', 'paid_not_delivered', 'failed'] as const) {
      expect(RECEIPT_TRANSITIONS[s]).toEqual([]);
      expect(isFinal(s)).toBe(true);
    }
    for (const s of IN_FLIGHT_STATUSES) expect(isFinal(s)).toBe(false);
  });

  it('keeps the signed payload while in flight and drops it at a final state (D15)', () => {
    const submitted = transition(at('signing'), 'submitted', NOW, { signed });
    expect(submitted.signed).toEqual(signed);
    const unknown = transition(submitted, 'unknown', NOW);
    expect(unknown.signed).toEqual(signed);
    const settled = transition(unknown, 'settled', NOW + 5, { txHash: 'abc' });
    expect(settled.signed).toBeUndefined();
    expect(settled).toMatchObject({ txHash: 'abc', settledAt: NOW + 5 });
  });

  it('does not mutate the receipt it is given', () => {
    const r = at('queued');
    transition(r, 'signing', NOW);
    expect(r.status).toBe('queued');
  });

  it('receipts never store query strings or fragments (E18)', () => {
    const r = createReceipt(
      { ...request, resourceUrl: 'https://shop.test/a?token=s3cret#f' },
      'd',
      'web',
      NOW,
    );
    expect(r.resourcePath).toBe('/a');
    expect(
      JSON.stringify(r, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain('s3cret');
  });
});

describe('recheckUnknown', () => {
  it('looks up only recent unknown receipts, and saves only what changed', async () => {
    const at = (id: string, status: ReceiptStatus, createdAt: number) =>
      ({ id, status, createdAt }) as Receipt;
    const now = RECHECK_WINDOW_MS + 1_000;
    const asked: string[] = [];
    const saved: Receipt[] = [];
    const out = await recheckUnknown({
      receipts: {
        inFlight: () =>
          Promise.resolve([
            at('too-old', 'unknown', 999),
            at('oldest-allowed', 'unknown', 1_000),
            at('still-paying', 'submitted', now),
            at('not-signed-yet', 'signing', now),
            at('waiting', 'unknown', now),
          ]),
        put: (r) => (saved.push(r), Promise.resolve()),
      },
      lookup: (r) => {
        asked.push(r.id);
        return Promise.resolve(
          r.id === 'waiting' ? { status: 'pending' } : { status: 'settled', txHash: 'tx' },
        );
      },
      now: () => now,
    });
    expect(asked).toEqual(['oldest-allowed', 'waiting']);
    expect(out).toMatchObject([{ id: 'oldest-allowed', status: 'settled', txHash: 'tx' }]);
    expect(saved).toEqual(out);
  });
});

describe('reconcileOnStartup', () => {
  function run(
    receipts: Receipt[],
    outcome: (r: Receipt) => ChainOutcome,
    fails: (r: Receipt) => boolean = () => false,
  ) {
    const saved: Receipt[] = [];
    const looked: string[] = [];
    const done = reconcileOnStartup({
      receipts: {
        inFlight: () => Promise.resolve(receipts),
        put: (r) => (saved.push(r), Promise.resolve()),
      },
      lookup: (r) => (
        looked.push(r.id),
        fails(r) ? Promise.reject(new Error('rpc down')) : Promise.resolve(outcome(r))
      ),
      now: () => NOW,
    });
    return { done, saved, looked };
  }

  it('picks up queued, signing, submitted and unknown receipts', async () => {
    const receipts = [
      at('queued', { id: 'q' }),
      at('signing', { id: 's-unsigned' }),
      at('signing', { id: 's-signed', signed }),
      at('submitted', { id: 'sub', signed }),
      at('unknown', { id: 'u', signed }),
    ];
    const { done, looked } = run(receipts, () => ({ status: 'settled', txHash: 'tx' }));
    const out = await done;
    expect(out.map((r) => [r.id, r.status])).toEqual([
      ['q', 'failed'],
      ['s-unsigned', 'failed'],
      ['s-signed', 'settled'],
      ['sub', 'settled'],
      ['u', 'settled'],
    ]);
    // Unsigned receipts never touch the chain: no money can have moved.
    expect(looked).toEqual(['s-signed', 'sub', 'u']);
  });

  it('moves a signed payment the chain has not seen to unknown, then failed once the chain says so', async () => {
    const pending = await run([at('submitted', { signed })], () => ({ status: 'pending' })).done;
    expect(pending[0]?.status).toBe('unknown');
    expect(pending[0]?.signed).toEqual(signed);
    const failed = await run([at('unknown', { signed })], () => ({ status: 'failed' })).done;
    expect(failed[0]).toMatchObject({ status: 'failed', failureReason: 'SETTLEMENT_FAILED' });
  });

  it('one failed lookup leaves that receipt unknown and still reconciles the rest', async () => {
    const { done } = run(
      [at('submitted', { id: 'a', signed }), at('submitted', { id: 'b', signed })],
      () => ({ status: 'settled', txHash: 'tx' }),
      (r) => r.id === 'a',
    );
    expect((await done).map((r) => [r.id, r.status])).toEqual([
      ['a', 'unknown'],
      ['b', 'settled'],
    ]);
  });

  it('persists every changed receipt and leaves unchanged ones alone', async () => {
    const { done, saved } = run([at('unknown', { id: 'u', signed })], () => ({
      status: 'pending',
    }));
    await done;
    expect(saved).toEqual([]);
    const second = run([at('submitted', { id: 's', signed })], () => ({ status: 'pending' }));
    await second.done;
    expect(second.saved.map((r) => r.status)).toEqual(['unknown']);
  });
});
