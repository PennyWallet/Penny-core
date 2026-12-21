/**
 * Approval sheet: the site's domain (prominent, punycode as given), its full origin, the payee, the amount,
 * why Penny is asking, what's left today, and "Trust this site for 30 days". Merchant text is shown as quoted
 * plain text, labelled as coming from the site (never as Penny's words, never as HTML).
 * Keyboard: focus starts on the sheet, Tab cycles inside it, Escape cancels.
 *
 * Roadmap: R5.02, R5.12 · Req: PAY4
 */
import type { AskReason, PaymentRequest } from '@penny/core';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Money } from './Money.js';

const WHY: Record<AskReason, string> = {
  untrusted_site: "You haven't paid this site before.",
  over_autopay: 'This is above your auto-pay limit.',
  rate_limited: 'This site was paid automatically a moment ago.',
  price_changed: 'The price changed since you last saw it.',
};

export interface ApprovalSheetProps {
  request: Pick<
    PaymentRequest,
    'displayDomain' | 'origin' | 'payTo' | 'description' | 'resourceUrl'
  >;
  reason: AskReason;
  amountLabel: string;
  /** e.g. "4.95 USDC left today for this browser". */
  remainingLabel?: string;
  onApprove(trustSite: boolean): void;
  onReject(): void;
}

export function ApprovalSheet(props: ApprovalSheetProps) {
  const { request, reason } = props;
  const [trust, setTrust] = useState(false);
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialog.current?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      props.onReject();
      return;
    }
    if (e.key !== 'Tab' || dialog.current === null) return;
    const focusable = dialog.current.querySelectorAll<HTMLElement>('button, input, a[href]');
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;
    if (
      e.shiftKey &&
      (document.activeElement === first || document.activeElement === dialog.current)
    ) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-stone-900/40 sm:items-center">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="w-full max-w-md space-y-4 rounded-t-2xl bg-white p-5 shadow-xl outline-none sm:rounded-2xl"
      >
        <div>
          <p className="text-sm text-stone-500">Pay</p>
          <h2 id={titleId} className="break-all text-2xl font-semibold text-stone-900">
            {request.displayDomain}
          </h2>
          <p className="break-all text-xs text-stone-500">{request.origin}</p>
        </div>

        <p className="text-3xl font-semibold">
          <Money value={props.amountLabel} />
        </p>
        <p className="text-sm text-stone-700">{WHY[reason]}</p>

        {request.description !== undefined && request.description !== '' && (
          <figure className="rounded-lg border border-dashed border-stone-300 p-3 text-sm">
            <figcaption className="text-xs text-stone-500">The site says:</figcaption>
            <blockquote className="mt-1 break-words text-stone-700">
              “{request.description}”
            </blockquote>
          </figure>
        )}

        <dl className="space-y-1 text-xs text-stone-600">
          <div className="flex gap-2">
            <dt className="shrink-0">Paid to</dt>
            <dd className="break-all font-mono">{request.payTo}</dd>
          </div>
          {props.remainingLabel !== undefined && (
            <div className="flex gap-2">
              <dt className="shrink-0">Limit</dt>
              <dd>{props.remainingLabel}</dd>
            </div>
          )}
        </dl>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={trust}
            onChange={(e) => setTrust(e.target.checked)}
            className="h-4 w-4"
          />
          Trust this site for 30 days (pay small amounts without asking)
        </label>

        <div className="flex gap-3">
          <button
            type="button"
            onClick={props.onReject}
            className="flex-1 rounded-lg border border-stone-300 px-4 py-2.5 font-medium hover:bg-stone-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => props.onApprove(trust)}
            aria-label={`Pay ${props.amountLabel} USDC to ${request.displayDomain}`}
            className="flex-1 rounded-lg bg-orange-700 px-4 py-2.5 font-medium text-white hover:bg-orange-800"
          >
            Pay <Money value={props.amountLabel} className="text-white [&>span]:text-orange-100" />
          </button>
        </div>
      </div>
    </div>
  );
}
