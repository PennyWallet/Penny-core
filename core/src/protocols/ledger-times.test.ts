import { rpc } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { limitLedgerTimesWait } from './ledger-times.js';
import { walletScheme } from './wallet-signer.js';

const HORIZON = 'https://horizon.example';
const LEDGERS = `${HORIZON}/ledgers?limit=20&order=desc`;
const RPC = 'https://rpc.example';
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const PAYER = { walletContractId: USDC, rpcUrl: RPC, horizonUrl: HORIZON };
const session = {
  expiresAtLedger: 1,
  authorizeEntry: () => Promise.reject(new Error('must not sign')),
};

/** Takes the connection and never answers; only the caller's signal ends the wait. */
const silent = (init?: RequestInit) =>
  new Promise<Response>((_ok, no) => {
    init?.signal?.addEventListener('abort', () => no(init.signal?.reason));
  });

function fakeNetwork(answer: (url: string, init?: RequestInit) => Promise<Response>) {
  const real = vi.fn((input: RequestInfo | URL, init?: RequestInit) => answer(String(input), init));
  vi.stubGlobal('fetch', real);
  return real;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('limitLedgerTimesWait', () => {
  it('gives up on a Horizon that never answers, and leaves every other call alone', async () => {
    const real = fakeNetwork((url, init) =>
      url.startsWith(`${HORIZON}/ledgers`) ? silent(init) : Promise.resolve(new Response('ok')),
    );
    limitLedgerTimesWait(HORIZON, 20);
    await expect(fetch(LEDGERS)).rejects.toThrow(/timeout/i);

    const init = { method: 'POST' };
    for (const url of [
      RPC,
      `${HORIZON}/accounts/G/operations`,
      'https://shop.example/ledgers',
      '/rpc',
    ])
      expect(await (await fetch(url, init)).text()).toBe('ok');
    for (const call of real.mock.calls.slice(1)) expect(call[1]).toBe(init);
  });

  it('passes an answer on, and still obeys the caller', async () => {
    fakeNetwork((_, init) =>
      init?.signal?.aborted
        ? Promise.reject(new Error('stopped'))
        : Promise.resolve(new Response('[]')),
    );
    limitLedgerTimesWait(`${HORIZON}/`);
    expect(await (await fetch(LEDGERS)).text()).toBe('[]');
    await expect(fetch(LEDGERS, { signal: AbortSignal.abort() })).rejects.toThrow('stopped');
  });

  it('is in place before a payment is built, and wraps fetch once', () => {
    const real = fakeNetwork(() => Promise.resolve(new Response()));
    walletScheme(PAYER, session);
    const once = globalThis.fetch;
    expect(once).not.toBe(real);
    walletScheme(PAYER, session);
    expect(globalThis.fetch).toBe(once);
  });

  // The official library itself, so an upgrade that asks Horizon some other way fails here.
  it('lets a payment go on when Horizon never answers', async () => {
    vi.spyOn(rpc.Server.prototype, 'getLatestLedger').mockResolvedValue({ sequence: 100 } as never);
    const asked: string[] = [];
    fakeNetwork((url, init) => {
      asked.push(url.startsWith(LEDGERS) ? 'ledger times' : url);
      return url.startsWith(HORIZON) ? silent(init) : Promise.reject(new Error('RPC reached'));
    });
    limitLedgerTimesWait(HORIZON, 20);
    const { scheme } = walletScheme(PAYER, session);
    const payment = scheme.createPaymentPayload(2, {
      scheme: 'exact',
      network: 'stellar:testnet',
      asset: USDC,
      amount: '1',
      payTo: USDC,
      maxTimeoutSeconds: 60,
      extra: { areFeesSponsored: true },
    });
    // The next step is simulating the transfer, over RPC.
    await expect(payment).rejects.toThrow('RPC reached');
    expect(asked).toEqual(['ledger times', `${RPC}/`]);
  });
});
