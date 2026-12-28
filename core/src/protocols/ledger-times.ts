/**
 * A time limit on a call the x402 library makes by itself. Before each payment `@x402/stellar` asks Horizon how
 * fast ledgers are closing, and neither it nor the Stellar SDK limits the wait. When Horizon took the connection
 * and never answered, a payment hung until its signature had expired (docs/spike-notes.md, R9.90).
 *
 * Giving up early is safe: the library then assumes 5 s a ledger, and our signing session still sets the expiry
 * from its own RPC reads (signing/expiry.ts). The library accepts neither a time limit nor a `fetch`, so this
 * wraps the global one, for that one address only.
 *
 * Roadmap: R9.90 · Req: PAY8 · Design: Decision.md T34
 */

/** Horizon normally answers in under a second. */
const WAIT_MS = 3_000;

let limited: typeof fetch | undefined;

/** Safe to call before every payment: it wraps `fetch` once. */
export function limitLedgerTimesWait(horizonUrl: string, waitMs = WAIT_MS): void {
  if (globalThis.fetch === limited) return;
  const ledgers = new URL('ledgers', horizonUrl.endsWith('/') ? horizonUrl : `${horizonUrl}/`).href;
  const real = globalThis.fetch;
  limited = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(ledgers)) return real(input, init);
    const limit = AbortSignal.timeout(waitMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
    return real(input, { ...init, signal });
  };
  globalThis.fetch = limited;
}
