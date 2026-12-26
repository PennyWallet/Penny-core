/**
 * Pairing (ARCHITECTURE.md §6.7, FLOW.md §3.2): a 6-char code from the device key, the PWA approve URL
 * (data in the fragment only, so it never reaches a server log), and on-chain verification of the
 * callback. The callback is never trusted alone: the rule must exist with exactly this key, our policy and
 * the daily limit the device asked for.
 *
 * Roadmap: R3.16, R9.61 · Req: L2 · Design: ARCHITECTURE.md §6.7, FLOW.md §3.2
 */
import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';
import { PennyError } from '../errors.js';
import type { Amount } from '../types.js';

export interface PairingRequest {
  /** Device public key, G-address. */
  publicKey: string;
  label: string;
  surface: 'extension' | 'cli';
  /** AmountStr of the requested daily cap. */
  capUsdc: string;
  /** Where the PWA sends the result: an extension ID or a loopback URL. Absent for CLI `--print`. */
  callback?: string;
}

export interface PairingCallback {
  contractId: string;
  ruleId: number;
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding. Only a display code: not a protocol encoding. */
function base32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function rawKey(publicKey: string): Uint8Array<ArrayBuffer> {
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new PennyError('INVALID_REQUEST', 'Device public key is not a G-address');
  }
  return new Uint8Array(StrKey.decodeEd25519PublicKey(publicKey));
}

/** First 6 chars of base32(sha256(raw key)): what the user compares on the device and in the PWA. */
export async function pairingCode(publicKey: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', rawKey(publicKey)));
  return base32(digest).slice(0, 6);
}

const requestSchema = z.object({
  pk: z.string().refine((s) => StrKey.isValidEd25519PublicKey(s), 'pk must be a G-address'),
  label: z.string().min(1).max(64),
  surface: z.enum(['extension', 'cli']),
  cap: z.string().regex(/^[1-9][0-9]*$/, 'cap must be positive base units'),
  cb: z.string().min(1).max(256).optional(),
});

/** PWA `/approve` URL. Everything goes in the fragment, which browsers never send to the server. */
export function approveUrl(pwaOrigin: string, req: PairingRequest): string {
  const origin = new URL(pwaOrigin);
  if (origin.protocol !== 'https:' && origin.protocol !== 'http:') {
    throw new PennyError('INVALID_REQUEST', 'PWA origin must be http(s)');
  }
  const fields = requestSchema.parse({
    pk: req.publicKey,
    label: req.label,
    surface: req.surface,
    cap: req.capUsdc,
    cb: req.callback,
  });
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) params.set(k, v);
  return `${origin.origin}/approve#${params.toString()}`;
}

/** PWA side: reads the request from `location.hash`. Outside data, so validated. */
export function parseApproveFragment(hash: string): PairingRequest {
  const params = Object.fromEntries(new URLSearchParams(hash.replace(/^#/, '')));
  const parsed = requestSchema.safeParse(params);
  if (!parsed.success) throw new PennyError('INVALID_REQUEST', 'Invalid pairing link');
  const { pk, label, surface, cap, cb } = parsed.data;
  const req: PairingRequest = { publicKey: pk, label, surface, capUsdc: cap };
  if (cb !== undefined) req.callback = cb;
  return req;
}

// ------------------------------------------------------------------ on-chain verification

/** The parts of the kit's `ContextRule` (smart-account-kit-bindings) that pairing checks. */
export interface OnChainRule {
  id: number;
  context_type: { tag: string; values?: unknown };
  signers: ReadonlyArray<{ tag: string; values: readonly unknown[] }>;
  policies: readonly string[];
}

export interface RuleReader {
  /** The rule on that smart account, or undefined if it does not exist. */
  getRule(contractId: string, ruleId: number): Promise<OnChainRule | undefined>;
  /** What the spending-limit policy allows that rule. Needed when `verifyPairing` is given a daily limit. */
  getLimit?(contractId: string, ruleId: number): Promise<OnChainLimit>;
}

export interface OnChainLimit {
  amount: Amount;
  periodLedgers: number;
}

/** The period of every daily limit Penny makes: the kit's `LEDGERS_PER_DAY`, without loading the kit here. */
export const DAILY_LIMIT_LEDGERS = 17_280;

export interface PairingExpectations {
  publicKey: string;
  ed25519Verifier: string;
  usdcContract: string;
  spendingLimitPolicy: string;
  /**
   * The limit this device asked for. A paired device always gives it, because another program approved the
   * rule. Left out only where the limit was just signed in the same place.
   */
  dailyLimit?: Amount | undefined;
}

export type PairingCheck = { ok: true } | { ok: false; reason: string };

const callbackSchema = z.object({
  contractId: z.string().refine((s) => StrKey.isValidContract(s), 'contractId must be a C-address'),
  ruleId: z.number().int().nonnegative(),
});

const sameBytes = (a: unknown, b: Uint8Array): boolean =>
  a instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Never trust the callback alone: rule `ruleId` on `contractId` must exist, apply to USDC transfers only,
 * have exactly one signer (our Ed25519 verifier with THIS device key) and carry the spending-limit policy,
 * set to the expected amount a day when one is given.
 */
export async function verifyPairing(
  callback: unknown,
  expected: PairingExpectations,
  rules: RuleReader,
): Promise<PairingCheck> {
  const cb = callbackSchema.safeParse(callback);
  if (!cb.success) return { ok: false, reason: 'malformed callback' };
  const key = rawKey(expected.publicKey);

  let rule: OnChainRule | undefined;
  try {
    rule = await rules.getRule(cb.data.contractId, cb.data.ruleId);
  } catch (e) {
    throw new PennyError('NETWORK_ERROR', 'Could not read the rule on-chain', { cause: e });
  }
  if (rule === undefined || rule.id !== cb.data.ruleId)
    return { ok: false, reason: 'rule not found' };

  const ctx = rule.context_type;
  const target = Array.isArray(ctx.values) ? (ctx.values as unknown[])[0] : undefined;
  if (ctx.tag !== 'CallContract' || target !== expected.usdcContract) {
    return { ok: false, reason: 'rule does not target the USDC contract' };
  }
  if (rule.signers.length !== 1) return { ok: false, reason: 'rule must have exactly one signer' };
  const [signer] = rule.signers;
  if (
    signer?.tag !== 'External' ||
    signer.values[0] !== expected.ed25519Verifier ||
    !sameBytes(signer.values[1], key)
  ) {
    return { ok: false, reason: 'rule signer is not this device key' };
  }
  if (!rule.policies.includes(expected.spendingLimitPolicy)) {
    return { ok: false, reason: 'rule has no spending-limit policy' };
  }
  if (expected.dailyLimit !== undefined) {
    let limit: OnChainLimit | undefined;
    try {
      limit = await rules.getLimit?.(cb.data.contractId, cb.data.ruleId);
    } catch (e) {
      throw new PennyError('NETWORK_ERROR', 'Could not read the daily limit on-chain', {
        cause: e,
      });
    }
    if (limit === undefined)
      throw new PennyError('NETWORK_ERROR', 'Could not read the daily limit on-chain');
    if (limit.amount !== expected.dailyLimit || limit.periodLedgers !== DAILY_LIMIT_LEDGERS)
      return { ok: false, reason: 'the daily limit on-chain is not the one this device asked for' };
  }
  return { ok: true };
}
