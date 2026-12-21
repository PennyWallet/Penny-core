/**
 * Payment queue: FIFO per device, independent devices, reservations, and no overspend under concurrency.
 *
 * Roadmap: R3.10
 */
import { describe, expect, it } from 'vitest';
import { PennyError } from '../errors.js';
import type { PaymentRequest } from '../types.js';
import { createPaymentQueue } from './payment-queue.js';

const req = (id: string, amount: bigint): PaymentRequest =>
  ({ id, amount }) as unknown as PaymentRequest;

/** A promise the test resolves by hand, to hold a payment "in flight". */
function gate(): { promise: Promise<void>; open: () => void } {
  let open = () => {};
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

describe('payment queue', () => {
  it('runs one payment at a time per device, in order', async () => {
    const q = createPaymentQueue();
    const log: string[] = [];
    const g = gate();
    const a = q.enqueue('d1', req('a', 1n), async () => {
      log.push('a start');
      await g.promise;
      log.push('a end');
    });
    const b = q.enqueue('d1', req('b', 1n), async () => {
      log.push('b');
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(['a start']);
    g.open();
    await Promise.all([a, b]);
    expect(log).toEqual(['a start', 'a end', 'b']);
  });

  it('runs different devices independently', async () => {
    const q = createPaymentQueue();
    const g = gate();
    const slow = q.enqueue('d1', req('a', 1n), () => g.promise);
    let otherRan = false;
    await q.enqueue('d2', req('b', 1n), async () => {
      otherRan = true;
    });
    expect(otherRan).toBe(true);
    g.open();
    await slow;
  });

  it('reserves queued amounts and releases them on settle and on failure', async () => {
    const q = createPaymentQueue();
    const g1 = gate();
    const g2 = gate();
    const ok = q.enqueue('d1', req('a', 300n), () => g1.promise);
    const bad = q.enqueue('d1', req('b', 200n), async () => {
      await g2.promise;
      throw new PennyError('SETTLEMENT_FAILED');
    });
    expect(q.reserved('d1')).toBe(500n);
    expect(q.reserved('d2')).toBe(0n);
    g1.open();
    await ok;
    expect(q.reserved('d1')).toBe(200n);
    g2.open();
    await expect(bad).rejects.toMatchObject({ code: 'SETTLEMENT_FAILED' });
    expect(q.reserved('d1')).toBe(0n);
  });

  it('a failed payment does not block the next one', async () => {
    const q = createPaymentQueue();
    const first = q.enqueue('d1', req('a', 1n), () => Promise.reject(new Error('boom')));
    const second = q.enqueue('d1', req('b', 1n), () => Promise.resolve('ran'));
    await expect(first).rejects.toThrow('boom');
    await expect(second).resolves.toBe('ran');
  });

  it('3 simultaneous requests never exceed the cap together', async () => {
    const q = createPaymentQueue();
    const capRemaining = 1_000_000n;
    const admit = (amount: bigint) => (reservedBefore: bigint) => {
      if (amount > capRemaining - reservedBefore) throw new PennyError('OVER_CAP');
    };
    const g = gate();
    // Started together, before any settles; a refusal is thrown at admission, synchronously.
    const started = [400_000n, 400_000n, 400_000n].map((amount, i) => {
      try {
        return q.enqueue(
          'd1',
          req(`r${i}`, amount),
          () => g.promise.then(() => amount),
          admit(amount),
        );
      } catch (e) {
        return Promise.reject(e);
      }
    });
    expect(q.reserved('d1')).toBe(800_000n);
    g.open();
    const results = await Promise.allSettled(started);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'OVER_CAP' });
    expect(q.reserved('d1')).toBe(0n);
  });

  it('a refused admission reserves nothing', () => {
    const q = createPaymentQueue();
    expect(() =>
      q.enqueue(
        'd1',
        req('a', 5n),
        () => Promise.resolve(),
        () => {
          throw new PennyError('OVER_CAP');
        },
      ),
    ).toThrow(PennyError);
    expect(q.reserved('d1')).toBe(0n);
  });
});
