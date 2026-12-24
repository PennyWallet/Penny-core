/**
 * Wallet handoff (R5.14, Decision D26): carries a wallet's PUBLIC birth facts from a browser that has them to a
 * new browser, as a link or QR code, because the shared indexer can't vouch for new wallets.
 *
 * - The code holds no secret: contract ID, passkey credential ID and public key, and the creation transaction.
 * - It is a claim, not a proof. The new browser stores it without the kit's "approved locally" marker, so the
 *   kit verifies all of it on-chain (creation transaction, deployer and salt from the credential, accepted code,
 *   the passkey as the primary signer, the live rule) and asks for a fresh passkey assertion before connecting.
 * - It travels in the URL fragment (`#handoff=`), which browsers never send to a server.
 *
 * Roadmap: R5.14 · Req: W2 · Design: Decision.md D26, FLOW.md §3.1
 */
import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';
import { PennyError } from '../errors.js';

/** A wallet's public birth facts, as the kit records them after creating or verifying it. */
export interface WalletHandoff {
  contractId: string;
  /** Base64url credential ID (the kit's format). */
  credentialId: string;
  /** 65-byte uncompressed secp256r1 public key of the passkey. */
  publicKey: Uint8Array;
  /** Lowercase hex WASM hash the wallet was created with. */
  birthWasmHash: string;
  /** Lowercase hex hash of the transaction that created the wallet. */
  creationTransactionHash: string;
  creationLedger: number;
  /** Set when the passkey is a backup (R8.03): the wallet's constructor hash and the rule holding this passkey. */
  backup?: { ruleId: number; constructorArgsHash: string };
}

const HEX64 = /^[0-9a-f]{64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const FRAGMENT_KEY = 'handoff';
/** Generous upper bound: a real code is about 400 characters. Stops a huge fragment before decoding. */
const MAX_CODE_LENGTH = 2048;

const Wire = z.object({
  v: z.literal(1),
  net: z.literal('stellar:testnet'),
  c: z.string().refine((s) => StrKey.isValidContract(s), 'contract ID'),
  k: z.string().min(16).max(1024).regex(B64URL),
  p: z.string().regex(B64URL),
  w: z.string().regex(HEX64),
  t: z.string().regex(HEX64),
  l: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  b: z.object({ r: z.number().int().positive(), a: z.string().regex(HEX64) }).optional(),
});

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function invalid(cause?: unknown): PennyError {
  return new PennyError(
    'INVALID_REQUEST',
    "This wallet link isn't valid. Make a new one in your other browser.",
    cause === undefined ? undefined : { cause },
  );
}

/** The handoff as a compact base64url code (JSON inside). */
export function encodeHandoff(h: WalletHandoff): string {
  if (h.publicKey.length !== 65 || h.publicKey[0] !== 0x04) throw invalid();
  const wire: z.infer<typeof Wire> = {
    v: 1,
    net: 'stellar:testnet',
    c: h.contractId,
    k: h.credentialId,
    p: toBase64Url(h.publicKey),
    w: h.birthWasmHash.toLowerCase(),
    t: h.creationTransactionHash.toLowerCase(),
    l: h.creationLedger,
    ...(h.backup === undefined
      ? {}
      : { b: { r: h.backup.ruleId, a: h.backup.constructorArgsHash.toLowerCase() } }),
  };
  const parsed = Wire.safeParse(wire);
  if (!parsed.success) throw invalid(parsed.error);
  return toBase64Url(new TextEncoder().encode(JSON.stringify(wire)));
}

/** Validates a code from outside (link, paste, QR). Throws `INVALID_REQUEST` for anything malformed. */
export function parseHandoff(code: string): WalletHandoff {
  const trimmed = code.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CODE_LENGTH || !B64URL.test(trimmed)) {
    throw invalid();
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(trimmed)));
  } catch (e) {
    throw invalid(e);
  }
  const parsed = Wire.safeParse(json);
  if (!parsed.success) throw invalid(parsed.error);
  const w = parsed.data;
  let publicKey: Uint8Array;
  try {
    publicKey = fromBase64Url(w.p);
  } catch (e) {
    throw invalid(e);
  }
  if (publicKey.length !== 65 || publicKey[0] !== 0x04) throw invalid();
  return {
    contractId: w.c,
    credentialId: w.k,
    publicKey,
    birthWasmHash: w.w,
    creationTransactionHash: w.t,
    creationLedger: w.l,
    ...(w.b === undefined ? {} : { backup: { ruleId: w.b.r, constructorArgsHash: w.b.a } }),
  };
}

/** `<pwaOrigin>/onboard#handoff=<code>`: what the QR code and the copy button carry. */
export function handoffLink(pwaOrigin: string, h: WalletHandoff): string {
  return `${new URL(pwaOrigin).origin}/onboard#${FRAGMENT_KEY}=${encodeHandoff(h)}`;
}

/**
 * The code from a URL fragment (`#handoff=…`) or from a pasted link or bare code. Undefined when there is none;
 * the code itself is validated by `parseHandoff`.
 */
export function handoffCodeFrom(input: string): string | undefined {
  const text = input.trim();
  const hashAt = text.indexOf('#');
  const fragment = hashAt >= 0 ? text.slice(hashAt + 1) : text;
  const match = new RegExp(`(?:^|&)${FRAGMENT_KEY}=([^&]*)`).exec(fragment);
  if (match) return match[1] === '' ? undefined : match[1];
  // A bare code pasted on its own.
  return hashAt < 0 && B64URL.test(text) && text.length > 0 ? text : undefined;
}
