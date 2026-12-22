/**
 * Approval sheet: the site's domain (prominent, punycode as given), its full origin, the payee, the amount,
 * why Penny is asking, what's left today, and "Trust this site for 30 days". Merchant text is shown as quoted
 * plain text, labelled as coming from the site (never as Penny's words, never as HTML).
 * Keyboard: focus starts on the sheet, Tab cycles inside it, Escape cancels, and focus goes back where it was
 * when the sheet closes. A screen reader hears the site and why Penny is asking. Answers once: a second press
 * (a double click, Enter held down) does nothing.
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
  const whyId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const answered = useRef(false);

  useEffect(() => {
    const before = document.activeElement;
    dialog.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const answer = (approve: boolean) => {
    if (answered.current) return;
    answered.current = true;
    if (approve) props.onApprove(trust);
    else props.onReject();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      answer(false);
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
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <div aria-hidden="true" className="animate-fade-in absolute inset-0 bg-scrim" />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={whyId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="animate-sheet-up sm:animate-sheet-pop relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-card bg-paper-raised px-6 pt-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-float outline-none sm:rounded-card sm:pt-6 sm:pb-6"
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-5 h-1 w-10 rounded-pill bg-rule-strong sm:hidden"
        />

        <header className="space-y-1">
          <p className="label">Pay</p>
          <h2 id={titleId} className="text-[1.375rem] leading-7 font-semibold break-all text-ink">
            {request.displayDomain}
          </h2>
          <p className="font-mono text-[0.75rem] leading-5 break-all text-ink-3">
            {request.origin}
          </p>
        </header>

        <div className="mt-6 border-y border-rule py-5">
          <p className="figure text-figure text-ink">
            <Money value={props.amountLabel} />
          </p>
          <p id={whyId} className="mt-3 text-body text-ink-2">
            {WHY[reason]}
          </p>
        </div>

        {request.description !== undefined && request.description !== '' && (
          <figure className="mt-5 rounded-control bg-paper-sunk px-4 py-3">
            <figcaption className="label">The site says:</figcaption>
            <blockquote className="mt-1.5 font-display text-body break-words text-ink-2 italic">
              “{request.description}”
            </blockquote>
          </figure>
        )}

        <dl className="mt-5 space-y-2 text-fine">
          <div className="grid grid-cols-[5.5rem_1fr] gap-3">
            <dt className="label pt-0.5">Paid to</dt>
            <dd className="font-mono text-[0.75rem] leading-5 break-all text-ink-2">
              {request.payTo}
            </dd>
          </div>
          {props.remainingLabel !== undefined && (
            <div className="grid grid-cols-[5.5rem_1fr] gap-3">
              <dt className="label pt-0.5">Limit</dt>
              <dd className="text-ink-2 tabular-nums">{props.remainingLabel}</dd>
            </div>
          )}
        </dl>

        <label className="mt-5 flex min-h-11 cursor-pointer items-start gap-3 text-body text-ink">
          <input
            type="checkbox"
            checked={trust}
            onChange={(e) => setTrust(e.target.checked)}
            className="mt-0.5 size-5 shrink-0 cursor-pointer"
          />
          <span>
            Trust this site for 30 days{' '}
            <span className="text-ink-3">(pay small amounts without asking)</span>
          </span>
        </label>

        <div className="mt-6 grid grid-cols-[1fr_1.6fr] gap-3">
          <button type="button" onClick={() => answer(false)} className="btn btn-secondary h-12">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => answer(true)}
            aria-label={`Pay ${props.amountLabel} USDC to ${request.displayDomain}`}
            className="btn btn-primary h-12"
          >
            Pay <Money value={props.amountLabel} className="[&>span]:text-on-accent/75" />
          </button>
        </div>
      </div>
    </div>
  );
}
