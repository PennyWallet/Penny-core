/**
 * Finds a signed payment on-chain when nobody told us its transaction hash (the site never answered). A signed
 * auth entry carries a nonce the chain accepts once, so a USDC transfer whose transaction holds that nonce IS
 * this payment; equal amounts to the same merchant can't be confused. Reads only: never signs or resends.
 *
 * "failed" needs proof: the signature has expired AND every ledger it could have landed in was searched.
 * Anything less stays "pending".
 *
 * Roadmap: R9.24 · Req: H1 · Design: Decision.md D32
 */
import {
  Address,
  FeeBumpTransaction,
  inspectAuthEntry,
  rpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import type { ChainOutcome } from '../receipts/receipts.js';
import type { Receipt } from '../types.js';

/** Signatures live 120 s at most (D10): far fewer ledgers than this, at any pace seen on testnet. */
const SEARCH_LEDGERS = 1_000;
const PAGE = 100;
const MAX_PAGES = 10;
const PENDING: ChainOutcome = { status: 'pending' };

export type PaymentSearchRpc = Pick<rpc.Server, 'getHealth' | 'getEvents' | 'getTransaction'>;

export async function findPayment(
  server: PaymentSearchRpc,
  receipt: Receipt,
  networkPassphrase: string,
): Promise<ChainOutcome> {
  const entryXdr = receipt.signed?.authEntriesXdr[0];
  if (entryXdr === undefined) return PENDING;
  const signed = inspectAuthEntry(xdr.SorobanAuthorizationEntry.fromXDR(entryXdr, 'base64'));
  const { address: payer, nonce, signatureExpirationLedger: expiry } = signed;
  if (payer === null || nonce === null || expiry === null) return PENDING;

  const { oldestLedger } = await server.getHealth();
  const wantedStart = Math.max(1, expiry - SEARCH_LEDGERS);
  // RPC keeps about a week. If part of the window is gone, a miss proves nothing.
  const wholeWindow = wantedStart >= oldestLedger;
  if (expiry < oldestLedger) return PENDING;

  const filters: rpc.Api.EventFilter[] = [
    {
      type: 'contract',
      contractIds: [receipt.asset.contract],
      topics: [
        [
          xdr.ScVal.scvSymbol('transfer').toXDR('base64'),
          new Address(payer).toScVal().toXDR('base64'),
          new Address(receipt.payTo).toScVal().toXDR('base64'),
          '*',
        ],
      ],
    },
  ];
  let page = await server.getEvents({
    filters,
    startLedger: Math.max(wantedStart, oldestLedger),
    limit: PAGE,
  });
  let unreadable = false;
  for (let i = 0; i < MAX_PAGES; i++) {
    for (const event of page.events) {
      if (event.ledger > expiry) break;
      const tx = await server.getTransaction(event.txHash);
      if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
        unreadable = true;
        continue;
      }
      if (carriesNonce(tx.envelopeXdr, payer, nonce, networkPassphrase))
        return { status: 'settled', txHash: event.txHash };
    }
    const last = page.events.at(-1);
    if (page.events.length < PAGE || (last !== undefined && last.ledger > expiry)) {
      const searchedAll = wholeWindow && !unreadable && page.latestLedger > expiry;
      return searchedAll ? { status: 'failed' } : PENDING;
    }
    page = await server.getEvents({ filters, cursor: page.cursor, limit: PAGE });
  }
  return PENDING;
}

function carriesNonce(
  envelope: xdr.TransactionEnvelope,
  payer: string,
  nonce: bigint,
  networkPassphrase: string,
): boolean {
  const parsed = TransactionBuilder.fromXDR(envelope.toXDR('base64'), networkPassphrase);
  const tx = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  return tx.operations.some(
    (op) =>
      op.type === 'invokeHostFunction' &&
      (op.auth ?? []).some((entry) => {
        const info = inspectAuthEntry(entry);
        return info.address === payer && info.nonce === nonce;
      }),
  );
}
