/**
 * The handoff code (R5.14, D26): round trip, the fragment/paste reader, and every malformed input refused as
 * INVALID_REQUEST before anything is stored or asked of the passkey.
 *
 * Roadmap: R5.14 · Req: W2
 */
import { describe, expect, it } from 'vitest';
import { PennyError } from '../errors.js';
import {
  encodeHandoff,
  handoffCodeFrom,
  handoffLink,
  parseHandoff,
  type WalletHandoff,
} from './handoff.js';

const KEY = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : i));
const H: WalletHandoff = {
  contractId: 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP',
  credentialId: 'UxnPyMv9tYvR9bRY9AVKLA',
  publicKey: KEY,
  birthWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  creationTransactionHash: '47aec64851a45fda0f3c85466ff3c3e9d4b870330131bcac3dcaacf2f79cf437',
  creationLedger: 6380748,
};

const code = (wire: unknown): string =>
  btoa(JSON.stringify(wire)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const WIRE = JSON.parse(atob(encodeHandoff(H).replace(/-/g, '+').replace(/_/g, '/'))) as Record<
  string,
  unknown
>;

function invalid(input: string): void {
  let err: unknown;
  try {
    parseHandoff(input);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(PennyError);
  expect((err as PennyError).code).toBe('INVALID_REQUEST');
}

describe('handoff code', () => {
  it('round-trips every field, and stays short enough for a QR code', () => {
    const c = encodeHandoff(H);
    expect(parseHandoff(c)).toEqual(H);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(c.length).toBeLessThan(600);
  });

  it('the link puts the code in the fragment, which never reaches a server', () => {
    const link = handoffLink('https://penny-wallet-app.vercel.app/settings', H);
    expect(link).toBe(`https://penny-wallet-app.vercel.app/onboard#handoff=${encodeHandoff(H)}`);
    expect(new URL(link).search).toBe('');
  });

  it('reads the code from a fragment, a pasted link, or a bare code; nothing otherwise', () => {
    const c = encodeHandoff(H);
    expect(handoffCodeFrom(`#handoff=${c}`)).toBe(c);
    expect(handoffCodeFrom(`  https://x.test/onboard#handoff=${c}  `)).toBe(c);
    expect(handoffCodeFrom(c)).toBe(c);
    expect(handoffCodeFrom('')).toBeUndefined();
    expect(handoffCodeFrom('#handoff=')).toBeUndefined();
    expect(handoffCodeFrom('#other=1')).toBeUndefined();
    expect(handoffCodeFrom('hello world')).toBeUndefined();
  });

  it('refuses junk, oversize input, and any field out of shape', () => {
    invalid('');
    invalid('not base64!');
    invalid('A'.repeat(2049));
    invalid(code({ ...WIRE, v: 2 }));
    invalid(code({ ...WIRE, net: 'stellar:pubnet' }));
    invalid(code({ ...WIRE, c: 'GAAAA' }));
    invalid(code({ ...WIRE, w: 'C514' + String(WIRE.w).slice(4) })); // upper-case hex
    invalid(code({ ...WIRE, t: 'ab' }));
    invalid(code({ ...WIRE, l: 0 }));
    invalid(code({ ...WIRE, l: -1 }));
    invalid(code({ ...WIRE, l: 1.5 }));
    invalid(code({ ...WIRE, k: 'short' }));
    invalid(code({ ...WIRE, p: 'AAAA' })); // not 65 bytes
    invalid(code({ ...WIRE, extra: undefined, p: undefined }));
    invalid(btoa('{"v":1').replace(/=+$/, ''));
  });

  it('accepts the first valid ledger (1) and refuses a key that is not uncompressed P-256', () => {
    expect(parseHandoff(code({ ...WIRE, l: 1 })).creationLedger).toBe(1);
    expect(() => encodeHandoff({ ...H, publicKey: new Uint8Array(65) })).toThrow(PennyError);
    expect(() => encodeHandoff({ ...H, publicKey: KEY.slice(0, 64) })).toThrow(PennyError);
  });
});
