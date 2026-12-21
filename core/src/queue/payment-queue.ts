/**
 * One payment in flight per device (FIFO); a queued amount is reserved against balance and cap from the
 * moment it is enqueued until it settles or fails (ARCHITECTURE.md §6.4, CH4).
 *
 * Roadmap: R3.10 · Req: PAY7 · Design: Decision.md D14
 */
import type { Amount, PaymentRequest } from '../types.js';

export interface PaymentQueue {
  /**
   * Reserves `req.amount`, then runs `run` once every earlier payment of this device has finished.
   * `admit` runs synchronously before the reservation with the amount already reserved, so a caller can
   * re-check limits after an await (e.g. user approval) and throw to refuse. Nothing is reserved if it throws.
   */
  enqueue<T>(
    deviceId: string,
    req: PaymentRequest,
    run: () => Promise<T>,
    admit?: (reservedBefore: Amount) => void,
  ): Promise<T>;
  /** Sum of amounts queued or in flight for this device. */
  reserved(deviceId: string): Amount;
}

export function createPaymentQueue(): PaymentQueue {
  const tails = new Map<string, Promise<unknown>>();
  const reservations = new Map<string, Map<string, Amount>>();

  const reserved = (deviceId: string): Amount => {
    let sum = 0n;
    for (const a of reservations.get(deviceId)?.values() ?? []) sum += a;
    return sum;
  };

  return {
    reserved,

    enqueue<T>(
      deviceId: string,
      req: PaymentRequest,
      run: () => Promise<T>,
      admit?: (reservedBefore: Amount) => void,
    ): Promise<T> {
      admit?.(reserved(deviceId));
      const forDevice = reservations.get(deviceId) ?? new Map<string, Amount>();
      reservations.set(deviceId, forDevice);
      // Keyed by request ID: enqueuing the same request twice must not double-count it.
      forDevice.set(req.id, req.amount);

      const previous = tails.get(deviceId) ?? Promise.resolve();
      const result = previous
        .catch(() => undefined)
        .then(run)
        .finally(() => {
          forDevice.delete(req.id);
          if (forDevice.size === 0) reservations.delete(deviceId);
        });
      const tail = result.catch(() => undefined);
      tails.set(deviceId, tail);
      void tail.then(() => {
        if (tails.get(deviceId) === tail) tails.delete(deviceId);
      });
      return result;
    },
  };
}
