/**
 * One receipt: site, path, amount, status, and an explorer link once there is a transaction.
 * Merchant-controlled text (domain, path) is rendered as plain text, never HTML (Constraints.md §3.2).
 * A ledger line: hairline-separated by the parent list, status as a word with a small mark, not a pill.
 *
 * Roadmap: R5.02 · Req: H1, H2
 */
import type { Receipt, ReceiptStatus } from '@penny/core';
import { Money } from './Money.js';

const STATUS: Record<ReceiptStatus, { text: string; tone: string; mark: string }> = {
  queued: { text: 'Waiting', tone: 'text-ink-3', mark: 'border border-ink-3' },
  signing: { text: 'Signing', tone: 'text-ink-3', mark: 'border border-ink-3' },
  submitted: { text: 'Sent', tone: 'text-ink-2', mark: 'bg-ink-2' },
  settled: { text: 'Paid', tone: 'text-positive', mark: 'bg-positive' },
  paid_not_delivered: {
    text: 'Paid, not delivered',
    tone: 'text-caution',
    mark: 'bg-caution',
  },
  failed: { text: 'Failed', tone: 'text-danger', mark: 'bg-danger' },
  unknown: { text: 'Checking', tone: 'text-ink-3', mark: 'border border-ink-3' },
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
    <li className="flex items-start justify-between gap-4 py-3.5">
      <div className="min-w-0 space-y-0.5">
        <p className="truncate text-lead font-semibold text-ink">{receipt.displayDomain}</p>
        <p className="truncate font-mono text-[0.75rem] leading-5 text-ink-3">
          {receipt.resourcePath}
        </p>
        <p className="text-fine text-ink-3">
          {when}
          {receipt.txHash !== undefined && (
            <>
              {' · '}
              <a
                href={explorerTxUrl(receipt.txHash)}
                target="_blank"
                rel="noreferrer"
                className="text-accent underline decoration-accent/40 hover:decoration-accent"
              >
                transaction
              </a>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Money value={amountLabel} className="figure text-lead text-ink" />
        <span className={`flex items-center gap-1.5 text-fine font-medium ${status.tone}`}>
          <span aria-hidden="true" className={`size-1.5 rotate-45 ${status.mark}`} />
          {status.text}
        </span>
      </div>
    </li>
  );
}
