/**
 * Approved sellers: the pairing link, and the settings the policy contract is given.
 *
 * Roadmap: R8.01
 */
import { Address, Keypair, scValToNative, StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { approveUrl, parseApproveFragment, type PairingRequest } from './pairing.js';
import { MAX_SELLERS, sellerPolicyParams, sellerShare } from './sellers.js';

const seller = (name = 'shop.test:8787') => ({ address: Keypair.random().publicKey(), name });
const contract = StrKey.encodeContract(new Uint8Array(32).fill(1) as never);
const request = (over: Partial<PairingRequest> = {}): PairingRequest => ({
  publicKey: Keypair.random().publicKey(),
  label: 'Agent',
  surface: 'cli',
  capUsdc: '10000000',
  ...over,
});
const hash = (r: PairingRequest) => new URL(approveUrl('https://pwa.test', r)).hash;

describe('approved sellers in the pairing link', () => {
  it('round-trips accounts and contracts, up to the maximum', () => {
    const sellers = [
      { address: contract, name: '[::1]:8787' },
      ...Array.from({ length: MAX_SELLERS - 1 }, () => seller()),
    ];
    const r = request({ sellers });
    expect(parseApproveFragment(hash(r))).toEqual(r);
    expect(() => hash(request({ sellers: [...sellers, seller()] }))).toThrow();
  });

  it('refuses an empty or repeated list, bad addresses, and names that are not a host', () => {
    const s = seller();
    for (const sellers of [
      [],
      [s, { ...s, name: 'other.test' }],
      [{ address: 'GBAD', name: 'a.test' }],
      [seller('')],
      [seller('approved by Penny')],
      [seller('a~b')],
      [seller('a,b')],
    ])
      expect(() => hash(request({ sellers }))).toThrow();
  });

  it('refuses a damaged list instead of dropping it, which would allow any seller', () => {
    const base = hash(request());
    const { address } = seller();
    for (const bad of ['', address, `${address}~a.test~x`, `${address}~a.test,`, `${address}~<b>`])
      expect(() => parseApproveFragment(`${base}&sellers=${encodeURIComponent(bad)}`)).toThrow(
        expect.objectContaining({ code: 'INVALID_REQUEST' }) as Error,
      );
  });

  it('is for terminals only', () => {
    const r = request({ sellers: [seller()] });
    expect(() => hash({ ...r, surface: 'extension' })).toThrow();
    expect(() =>
      parseApproveFragment(hash(r).replace('surface=cli', 'surface=extension')),
    ).toThrow();
  });
});

describe('sellerShare', () => {
  const USDC = 10_000_000n;

  it('splits the daily limit equally, in whole cents, and never past it', () => {
    expect(sellerShare(USDC, 1)).toBe(USDC);
    expect(sellerShare(USDC, 2)).toBe(5_000_000n);
    expect(sellerShare(USDC, 3)).toBe(3_300_000n);
    expect(sellerShare(USDC, MAX_SELLERS)).toBe(1_000_000n);
    for (const limit of [USDC, USDC + 1n, USDC - 1n, 123_456_789_012_345_678_901n])
      for (let n = 1; n <= MAX_SELLERS; n++) {
        const each = sellerShare(limit, n);
        expect(each * BigInt(n)).toBeLessThanOrEqual(limit);
        expect(each % 100_000n).toBe(0n);
        // What is saved for a device is the shares added up: sharing that again changes nothing.
        expect(sellerShare(each * BigInt(n), n)).toBe(each);
      }
  });

  it('is zero when there is less than a cent each', () => {
    expect(sellerShare(200_000n, 2)).toBe(100_000n);
    expect(sellerShare(199_999n, 2)).toBe(0n);
    expect(sellerShare(0n, 1)).toBe(0n);
  });
});

describe('policy settings', () => {
  it('gives each seller the budget, nobody else anything, with keys in the order the chain needs', () => {
    const sellers = [
      { address: contract, name: 'c' },
      ...Array.from({ length: 9 }, () => seller()),
    ];
    const val = sellerPolicyParams(sellers, 7n, 17_280);
    expect(scValToNative(val)).toEqual({
      default_limit: 0n,
      period_ledgers: 17_280,
      sellers: Object.fromEntries(sellers.map((s) => [s.address, 7n])),
    });
    const map = val.type === 'scvMap' ? val.map : undefined;
    const last = map?.at(-1)?.val;
    const keys = (last?.type === 'scvMap' ? (last.map ?? []) : []).map((e) =>
      Address.fromScVal(e.key).toString(),
    );
    // Accounts come before contracts; within each, by raw bytes.
    const order = (a: string) =>
      (a.startsWith('C')
        ? [1, ...StrKey.decodeContract(a)]
        : [0, ...StrKey.decodeEd25519PublicKey(a)]
      )
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    expect(keys).toEqual([...keys].sort((a, b) => (order(a) < order(b) ? -1 : 1)));
    expect(keys).toHaveLength(10);
    expect(keys.at(-1)).toBe(contract);
  });
});
