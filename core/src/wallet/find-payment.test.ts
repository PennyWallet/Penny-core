/** findPayment against transactions built with the SDK: only the payment's own nonce counts, and "failed" needs proof. */
import {
  Account,
  Address,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { TESTNET_PASSPHRASE, TESTNET_USDC } from '../config/networks.js';
import type { Receipt } from '../types.js';
import { findPayment, type PaymentSearchRpc } from './find-payment.js';

const WALLET = 'CD6V3XROGIJSNCVNI2HHZK5MCEM26PV2YUZLP7GVI5TXYJUGUGG46DOP';
const MERCHANT = Keypair.random().publicKey();
const EXPIRY = 5_000;
const { SUCCESS, NOT_FOUND } = rpc.Api.GetTransactionStatus;

const transfer = () =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(TESTNET_USDC.contract).toScAddress(),
    functionName: 'transfer',
    args: [
      new Address(WALLET).toScVal(),
      new Address(MERCHANT).toScVal(),
      nativeToScVal(500_000n, { type: 'i128' }),
    ],
  });
const entry = (nonce: string) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(WALLET).toScAddress(),
        nonce: xdr.Int64.fromString(nonce),
        signatureExpirationLedger: EXPIRY,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(transfer()),
      subInvocations: [],
    }),
  });
function envelope(nonce: string, feeBump = false) {
  const payer = Keypair.random();
  const tx = new TransactionBuilder(new Account(payer.publicKey(), '1'), {
    fee: '100',
    networkPassphrase: TESTNET_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(transfer()),
        auth: [entry(nonce)],
      }),
    )
    .setTimeout(30)
    .build();
  tx.sign(payer);
  if (!feeBump) return tx.toEnvelope();
  return TransactionBuilder.buildFeeBumpTransaction(
    payer,
    '1000',
    tx,
    TESTNET_PASSPHRASE,
  ).toEnvelope();
}

const receipt = {
  id: 'r1',
  payTo: MERCHANT,
  asset: { code: 'USDC', contract: TESTNET_USDC.contract },
  signed: { authEntriesXdr: [entry('42').toXDR('base64')] },
} as unknown as Receipt;

type Seen = { txHash: string; ledger?: number; envelopeXdr?: xdr.TransactionEnvelope };
function server(opts: { events?: Seen[]; latest?: number; oldest?: number; page?: number }) {
  const events = opts.events ?? [];
  const size = opts.page ?? 100;
  const getEvents = vi.fn((req: { cursor?: string }) => {
    const from = Number(req.cursor ?? 0);
    return Promise.resolve({
      events: events
        .slice(from, from + size)
        .map((e) => ({ txHash: e.txHash, ledger: e.ledger ?? EXPIRY - 10 })),
      cursor: String(from + size),
      latestLedger: opts.latest ?? EXPIRY + 1,
    });
  });
  const io = {
    getHealth: () => Promise.resolve({ oldestLedger: opts.oldest ?? 1 }),
    getEvents,
    getTransaction: (hash: string) => {
      const e = events.find((x) => x.txHash === hash);
      return Promise.resolve(
        e?.envelopeXdr === undefined
          ? { status: NOT_FOUND }
          : { status: SUCCESS, envelopeXdr: e.envelopeXdr },
      );
    },
  } as unknown as PaymentSearchRpc;
  return { io, getEvents };
}
const find = (opts: Parameters<typeof server>[0], r = receipt) =>
  findPayment(server(opts).io, r, TESTNET_PASSPHRASE);

describe('findPayment', () => {
  it('finds the transaction by nonce, also in a fee bump, among equal payments', async () => {
    for (const feeBump of [false, true]) {
      const events = [
        { txHash: 'other', envelopeXdr: envelope('41') },
        { txHash: 'mine', envelopeXdr: envelope('42', feeBump) },
      ];
      expect(await find({ events })).toEqual({ status: 'settled', txHash: 'mine' });
    }
  });

  it('an equal payment with another nonce is not this one', async () => {
    const events = [{ txHash: 'other', envelopeXdr: envelope('41') }];
    expect(await find({ events })).toEqual({ status: 'failed' });
  });

  it('is failed only after the signature expired: == expiry waits, +1 is failed', async () => {
    expect(await find({ latest: EXPIRY })).toEqual({ status: 'pending' });
    expect(await find({ latest: EXPIRY + 1 })).toEqual({ status: 'failed' });
  });

  it('stays pending when RPC no longer has the whole window, or a transaction is unreadable', async () => {
    expect(await find({ oldest: EXPIRY - 1_000 })).toEqual({ status: 'failed' });
    expect(await find({ oldest: EXPIRY - 999 })).toEqual({ status: 'pending' });
    expect(await find({ oldest: EXPIRY + 1 })).toEqual({ status: 'pending' });
    expect(await find({ events: [{ txHash: 'gone' }] })).toEqual({ status: 'pending' });
  });

  it('reads further pages', async () => {
    const events: Seen[] = Array.from({ length: 100 }, (_, i) => ({
      txHash: `t${i}`,
      envelopeXdr: envelope('41'),
    }));
    events.push({ txHash: 'mine', envelopeXdr: envelope('42') });
    const { io, getEvents } = server({ events });
    expect(await findPayment(io, receipt, TESTNET_PASSPHRASE)).toEqual({
      status: 'settled',
      txHash: 'mine',
    });
    expect(getEvents).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: '100' }));
  });

  it('a receipt without a signed payment is pending', async () => {
    const { signed: _signed, ...unsigned } = receipt;
    expect(await find({}, unsigned)).toEqual({ status: 'pending' });
  });
});
