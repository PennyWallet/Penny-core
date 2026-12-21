/**
 * One receipt: site, path, amount, status, and an explorer link once there is a transaction.
 * Merchant-controlled text (domain, path) is rendered as plain text, never HTML (Constraints.md §3.2).
 *
 * Roadmap: R5.02 · Req: H1, H2
 */
import type { Receipt, ReceiptStatus } from '@penny/core';
import { Money } from './Money.js';

const STATUS: Record<ReceiptStatus, { text: string; tone: string }> = {
  queued: { text: 'Waiting', tone: 'bg-stone-100 text-stone-700' },
  signing: { text: 'Signing', tone: 'bg-stone-100 text-stone-700' },
  submitted: { text: 'Sent', tone: 'bg-sky-100 text-sky-800' },
  settled: { text: 'Paid', tone: 'bg-emerald-100 text-emerald-800' },
  paid_not_delivered: { text: 'Paid, not delivered', tone: 'bg-amber-100 text-amber-900' },
  failed: { text: 'Failed', tone: 'bg-red-100 text-red-800' },
  unknown: { text: 'Checking', tone: 'bg-stone-100 text-stone-700' },
};

export function ReceiptRow({
  receipt,
  amountLabel,
  explorerTxUrl,
  when,
}: {
  receipt: Pick<Receipt, 'status' | 'displayDomain' | 'resourcePath' | 'txHash'>;
  amountLabel: string;
  /** Builds the explorer link for a tx hash. */
  explorerTxUrl: (hash: string) => string;
  when: string;
}) {
  const status = STATUS[receipt.status] ?? STATUS.unknown;
  return (
    <li className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="truncate font-medium">{receipt.displayDomain}</p>
        <p className="truncate text-xs text-stone-500">
          {receipt.resourcePath} · {when}
          {receipt.txHash !== undefined && (
            <>
              {' · '}
              <a
                href={explorerTxUrl(receipt.txHash)}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                transaction
              </a>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Money value={amountLabel} className="text-sm font-medium" />
        <span className={`rounded px-1.5 py-0.5 text-xs ${status.tone}`}>{status.text}</span>
      </div>
    </li>
  );
}
