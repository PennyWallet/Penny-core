/**
 * Pairing: code, approve URL fragment, and on-chain verification against a fake rule reader.
 *
 * Roadmap: R3.16, R9.61
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { LEDGERS_PER_DAY } from 'smart-account-kit';
import { describe, expect, it } from 'vitest';
import { TESTNET_USDC } from '../config/networks.js';
import {
  approveUrl,
  DAILY_LIMIT_LEDGERS,
  pairingCode,
  parseApproveFragment,
  verifyPairing,
  type OnChainRule,
  type PairingRequest,
} from './pairing.js';
import type { OnChainSellers } from './sellers.js';

const device = Keypair.random();
const attacker = Keypair.random();
const VERIFIER = StrKey.encodeContract(new Uint8Array(32).fill(9) as never);
const POLICY = StrKey.encodeContract(new Uint8Array(32).fill(5) as never);
const WALLET = StrKey.encodeContract(new Uint8Array(32).fill(7) as never);
const expected = {
  publicKey: device.publicKey(),
  ed25519Verifier: VERIFIER,
  usdcContract: TESTNET_USDC.contract,
  spendingLimitPolicy: POLICY,
};

const goodRule = (over: Partial<OnChainRule> = {}): OnChainRule => ({
  id: 3,
  context_type: { tag: 'CallContract', values: [TESTNET_USDC.contract] },
  signers: [{ tag: 'External', values: [VERIFIER, new Uint8Array(device.rawPublicKey())] }],
  policies: [POLICY],
  ...over,
});
const reader = (rule: OnChainRule | undefined) => ({
  getRule: (contractId: string, ruleId: number) => {
    expect(contractId).toBe(WALLET);
    return Promise.resolve(rule && rule.id === ruleId ? rule : undefined);
  },
});

describe('pairing code', () => {
  it('is 6 base32 characters and stable for a key', async () => {
    const code = await pairingCode(device.publicKey());
    expect(code).toMatch(/^[A-Z2-7]{6}$/);
    expect(await pairingCode(device.publicKey())).toBe(code);
  });

  it('differs between keys', async () => {
    const codes = new Set(
      await Promise.all(
        Array.from({ length: 20 }, () => pairingCode(Keypair.random().publicKey())),
      ),
    );
    expect(codes.size).toBe(20);
  });

  it('matches sha256 of the raw key in RFC 4648 base32', async () => {
    // Raw key of all zero bytes: sha256 = 66687aad…, base32 starts "MZUH".
    const zeroKey = StrKey.encodeEd25519PublicKey(new Uint8Array(32) as never);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(32)));
    expect(Array.from(digest.slice(0, 2), (b) => b.toString(16).padStart(2, '0')).join('')).toBe(
      '6668',
    );
    expect((await pairingCode(zeroKey)).slice(0, 4)).toBe('MZUH');
  });

  it('rejects a non-G key', async () => {
    await expect(pairingCode('SBADKEY')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});

describe('approve URL', () => {
  const req: PairingRequest = {
    publicKey: device.publicKey(),
    label: 'Chrome on laptop & co',
    surface: 'extension',
    capUsdc: '50000000',
    callback: 'abcdefghijklmnopabcdefghijklmnop',
  };

  it('carries data only in the fragment and round-trips', () => {
    const url = new URL(approveUrl('http://localhost:5173/ignored?x=1', req));
    expect(url.origin + url.pathname).toBe('http://localhost:5173/approve');
    expect(url.search).toBe('');
    expect(parseApproveFragment(url.hash)).toEqual(req);
  });

  it('omits the callback for CLI --print', () => {
    const { callback: _cb, ...rest } = req;
    const printReq = { ...rest, surface: 'cli' as const };
    const url = approveUrl('https://pwa.test', printReq);
    expect(url).not.toContain('cb=');
    expect(parseApproveFragment(new URL(url).hash)).toEqual(printReq);
  });

  it('rejects bad input on both sides', () => {
    expect(() => approveUrl('javascript:alert(1)', req)).toThrow();
    expect(() => approveUrl('https://pwa.test', { ...req, capUsdc: '0' })).toThrow();
    expect(() => parseApproveFragment('#pk=GBAD&label=x&surface=extension&cap=1')).toThrow(
      expect.objectContaining({ code: 'INVALID_REQUEST' }) as Error,
    );
    expect(() =>
      parseApproveFragment(`#pk=${device.publicKey()}&label=x&surface=web&cap=1`),
    ).toThrow();
  });
});

describe('verifyPairing', () => {
  const cb = { contractId: WALLET, ruleId: 3 };

  it('accepts a rule with exactly this device key, USDC target and the spending-limit policy', async () => {
    expect(await verifyPairing(cb, expected, reader(goodRule()))).toEqual({ ok: true });
  });

  it('rejects a callback whose rule has a different signer (attacker key)', async () => {
    const rule = goodRule({
      signers: [{ tag: 'External', values: [VERIFIER, new Uint8Array(attacker.rawPublicKey())] }],
    });
    expect(await verifyPairing(cb, expected, reader(rule))).toEqual({
      ok: false,
      reason: 'rule signer is not this device key',
    });
  });

  it('rejects a missing rule', async () => {
    expect(await verifyPairing(cb, expected, reader(undefined))).toMatchObject({
      ok: false,
      reason: 'rule not found',
    });
    expect(await verifyPairing({ ...cb, ruleId: 4 }, expected, reader(goodRule()))).toMatchObject({
      ok: false,
    });
  });

  it('rejects extra signers, other verifiers, Delegated signers, other targets and missing policy', async () => {
    const extKey = new Uint8Array(device.rawPublicKey());
    const bad: OnChainRule[] = [
      goodRule({
        signers: [
          { tag: 'External', values: [VERIFIER, extKey] },
          { tag: 'Delegated', values: [attacker.publicKey()] },
        ],
      }),
      goodRule({ signers: [{ tag: 'External', values: [POLICY, extKey] }] }),
      goodRule({ signers: [{ tag: 'Delegated', values: [device.publicKey()] }] }),
      goodRule({ context_type: { tag: 'Default' } }),
      goodRule({ context_type: { tag: 'CallContract', values: [POLICY] } }),
      goodRule({ policies: [] }),
    ];
    for (const rule of bad)
      expect((await verifyPairing(cb, expected, reader(rule))).ok).toBe(false);
  });

  describe('with the daily limit the device asked for', () => {
    const asked = { ...expected, dailyLimit: 50_000_000n };
    const check = (amount: bigint, periodLedgers = DAILY_LIMIT_LEDGERS) =>
      verifyPairing(cb, asked, {
        ...reader(goodRule()),
        getLimit: (contractId, ruleId) => {
          expect([contractId, ruleId]).toEqual([WALLET, 3]);
          return Promise.resolve({ amount, periodLedgers });
        },
      });

    it('uses the same day as the limits the wallet makes', () => {
      expect(DAILY_LIMIT_LEDGERS).toBe(LEDGERS_PER_DAY);
    });

    it('accepts exactly that amount a day, and nothing one unit away', async () => {
      expect(await check(50_000_000n)).toEqual({ ok: true });
      for (const other of [50_000_001n, 49_999_999n, 0n])
        expect(await check(other)).toEqual({
          ok: false,
          reason: 'the daily limit on-chain is not the one this device asked for',
        });
    });

    it('rejects the right amount over another period', async () => {
      for (const ledgers of [1, DAILY_LIMIT_LEDGERS - 1, DAILY_LIMIT_LEDGERS + 1])
        expect(await check(50_000_000n, ledgers)).toMatchObject({ ok: false });
    });

    it('is an error, never a pass, when the limit cannot be read', async () => {
      const down = { ...reader(goodRule()), getLimit: () => Promise.reject(new Error('down')) };
      for (const rules of [down, reader(goodRule())])
        await expect(verifyPairing(cb, asked, rules)).rejects.toMatchObject({
          code: 'NETWORK_ERROR',
        });
    });
  });

  describe('with the approved sellers the device asked for', () => {
    const SELLERS = StrKey.encodeContract(new Uint8Array(32).fill(6) as never);
    const [a, b, c] = [Keypair.random(), Keypair.random(), Keypair.random()].map((k) =>
      k.publicKey(),
    ) as [string, string, string];
    const sellers = [
      { address: a, name: 'a.test' },
      { address: b, name: 'b.test' },
    ];
    const asked = { ...expected, approved: { policy: SELLERS, list: { sellers, budget: 10n } } };
    const good = {
      defaultLimit: 0n,
      periodLedgers: DAILY_LIMIT_LEDGERS,
      budgets: new Map([
        [b, 10n],
        [a, 10n],
      ]),
    };
    const check = (over: Partial<OnChainSellers> = {}, policies = [SELLERS]) =>
      verifyPairing(cb, asked, {
        ...reader(goodRule({ policies })),
        getSellers: () => Promise.resolve({ ...good, ...over }),
      });

    it('accepts exactly that list', async () => {
      expect(await check()).toEqual({ ok: true });
    });

    it('refuses a rule without the seller policy, as the oldest web app would make', async () => {
      expect(await check({}, [POLICY])).toMatchObject({ ok: false });
    });

    it('refuses a second limit next to it: standard shops would refuse every payment (D48)', async () => {
      for (const policies of [
        [POLICY, SELLERS],
        [SELLERS, POLICY],
        [SELLERS, SELLERS],
      ])
        expect(await check({}, policies)).toEqual({
          ok: false,
          reason: 'the wallet added another limit, which most shops refuse',
        });
    });

    it('checks only which policy it is where the list was just signed in the same place', async () => {
      const own = { ...expected, approved: { policy: SELLERS } };
      expect(await verifyPairing(cb, own, reader(goodRule({ policies: [SELLERS] })))).toEqual({
        ok: true,
      });
      expect(await verifyPairing(cb, own, reader(goodRule({ policies: [POLICY] })))).toMatchObject({
        ok: false,
      });
    });

    it('still needs this exact key, on USDC only', async () => {
      const rules = { getSellers: () => Promise.resolve(good) };
      const other = goodRule({
        policies: [SELLERS],
        context_type: { tag: 'CallContract', values: [POLICY] },
      });
      expect(await verifyPairing(cb, asked, { ...reader(other), ...rules })).toMatchObject({
        ok: false,
      });
      const signers = [{ tag: 'External', values: [VERIFIER, new Uint8Array(32).fill(9)] }];
      const stolen = goodRule({ policies: [SELLERS], signers });
      expect(await verifyPairing(cb, asked, { ...reader(stolen), ...rules })).toMatchObject({
        ok: false,
      });
    });

    it('refuses a seller more, a seller less, another budget or period, and room for anyone', async () => {
      const lists: Partial<OnChainSellers>[] = [
        { budgets: new Map([...good.budgets, [c, 10n]]) },
        { budgets: new Map([[a, 10n]]) },
        {
          budgets: new Map([
            [a, 10n],
            [c, 10n],
          ]),
        },
        {
          budgets: new Map([
            [a, 10n],
            [b, 11n],
          ]),
        },
        { periodLedgers: 1 },
        { defaultLimit: 1n },
      ];
      for (const over of lists)
        expect(await check(over)).toEqual({
          ok: false,
          reason: 'the sellers on-chain are not the ones this device asked for',
        });
    });

    it('is an error, never a pass, when the list cannot be read', async () => {
      const rule = reader(goodRule({ policies: [SELLERS] }));
      for (const rules of [rule, { ...rule, getSellers: () => Promise.reject(new Error('down')) }])
        await expect(verifyPairing(cb, asked, rules)).rejects.toMatchObject({
          code: 'NETWORK_ERROR',
        });
    });
  });

  it('rejects a malformed callback without reading the chain', async () => {
    const never = { getRule: () => Promise.reject(new Error('should not be called')) };
    for (const c of [
      null,
      {},
      { contractId: device.publicKey(), ruleId: 1 },
      { contractId: WALLET, ruleId: -1 },
    ]) {
      expect(await verifyPairing(c, expected, never)).toEqual({
        ok: false,
        reason: 'malformed callback',
      });
    }
  });

  it('reports a failed chain read as NETWORK_ERROR, never as success', async () => {
    const down = { getRule: () => Promise.reject(new Error('rpc down')) };
    await expect(verifyPairing(cb, expected, down)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
  });
});
