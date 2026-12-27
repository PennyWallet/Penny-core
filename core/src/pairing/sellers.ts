/**
 * Approved sellers: the only addresses a paired terminal may pay, enforced by our policy contract
 * (`contracts/site-budget`) on the device's rule. The names are what the asking device says they are; the chain
 * knows addresses only.
 *
 * That contract is the only limit on such a device: each seller gets an equal share of the daily limit, so all of
 * them together never pass it. It emits no event, and standard x402 shops refuse a payment that emits anything but
 * the transfer, which OpenZeppelin's spending limit does (D48).
 *
 * Roadmap: R8.01, R9.77 · Req: L8 · Design: Decision.md D46, D47, D48
 */
import { Address, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk';
import { z } from 'zod';
import type { Amount } from '../types.js';

/** Keeps the pairing link short enough for a QR code. The contract itself takes 50. */
export const MAX_SELLERS = 10;

const sellerSchema = z.object({
  address: z
    .string()
    .refine((s) => StrKey.isValidEd25519PublicKey(s) || StrKey.isValidContract(s), 'bad address'),
  // A host name and port, nothing else: the approval page shows it next to the address.
  name: z.string().regex(/^[a-z0-9.\-:[\]]{1,100}$/i, 'must be a host name'),
});
export type ApprovedSeller = z.infer<typeof sellerSchema>;

export const sellersSchema = z
  .array(sellerSchema)
  .min(1)
  .max(MAX_SELLERS)
  .refine((all) => new Set(all.map((s) => s.address)).size === all.length, 'repeated seller');

/** `address~name,address~name`: neither part can hold a separator. */
export const encodeSellers = (sellers: readonly ApprovedSeller[]): string =>
  sellers.map((s) => `${s.address}~${s.name}`).join(',');

export const sellersParam = z
  .string()
  .max(2_000)
  .transform((text) =>
    text.split(',').map((part) => {
      const [address = '', name = '', ...rest] = part.split('~');
      return { address, name: rest.length === 0 ? name : '' };
    }),
  )
  .pipe(sellersSchema);

/** Shares are whole cents, so the amounts a person approves are the amounts on-chain. */
const CENT: Amount = 100_000n;

/** What each of `count` approved sellers may take a day. Zero when the limit is too small to share. */
export function sellerShare(dailyLimit: Amount, count: number): Amount {
  const share = dailyLimit / BigInt(count);
  return share - (share % CENT);
}

/** What the policy holds for a rule, as pairing compares it. */
export interface OnChainSellers {
  defaultLimit: Amount;
  periodLedgers: number;
  /** Seller address → budget per period. */
  budgets: ReadonlyMap<string, Amount>;
}

/** Exactly these sellers, each up to `budget` a day, and nobody else. */
export function onlyTheseSellers(
  found: OnChainSellers,
  sellers: readonly ApprovedSeller[],
  budget: Amount,
  periodLedgers: number,
): boolean {
  return (
    found.defaultLimit === 0n &&
    found.periodLedgers === periodLedgers &&
    found.budgets.size === sellers.length &&
    sellers.every((s) => found.budgets.get(s.address) === budget)
  );
}

const i128 = (n: Amount) => nativeToScVal(n, { type: 'i128' });
const byBytes = (a: Uint8Array, b: Uint8Array): number => {
  const at = a.findIndex((x, i) => x !== b[i]);
  return at === -1 ? 0 : (a[at] ?? 0) - (b[at] ?? 0);
};

/** The policy's `SiteBudgetParams`. A map's keys must be in the chain's order, which is that of their bytes. */
export function sellerPolicyParams(
  sellers: readonly ApprovedSeller[],
  budget: Amount,
  periodLedgers: number,
): xdr.ScVal {
  const field = (name: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val });
  const budgets = sellers
    .map((s) => new Address(s.address).toScVal())
    .map((key) => ({ key, bytes: new Uint8Array(key.toXdr()) }))
    .sort((a, b) => byBytes(a.bytes, b.bytes))
    .map(({ key }) => new xdr.ScMapEntry({ key, val: i128(budget) }));
  return xdr.ScVal.scvMap([
    field('default_limit', i128(0n)),
    field('period_ledgers', xdr.ScVal.scvU32(periodLedgers)),
    field('sellers', xdr.ScVal.scvMap(budgets)),
  ]);
}
