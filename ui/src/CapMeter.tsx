/**
 * Spent / cap for one device today, with an 'estimated' label when the numbers come from local receipts
 * instead of the chain (B9). Amount labels are formatted by the caller; the bar uses the raw bigints.
 * Drawn as 20 blocks (night ledger, D27): each block is 5 % of the cap, so the limit reads like a gauge.
 *
 * Roadmap: R5.02, R5.16 · Req: L3
 */

/** Per-mille of `cap` spent, clamped to 0..1000. Integer maths: these are money amounts. */
export function spentPerMille(spent: bigint, cap: bigint): number {
  if (cap <= 0n) return 1000;
  const pm = (spent * 1000n) / cap;
  return pm < 0n ? 0 : pm > 1000n ? 1000 : Number(pm);
}

export const SEGMENTS = 20;

/** Blocks to fill for `pm` per-mille: any spending shows at least one block, the cap fills all of them. */
export function filledSegments(pm: number, segments: number = SEGMENTS): number {
  if (pm <= 0) return 0;
  if (pm >= 1000) return segments;
  return Math.min(segments, Math.ceil((pm * segments) / 1000));
}

export function CapMeter({
  label,
  spent,
  cap,
  spentLabel,
  capLabel,
  estimated,
  resetsLabel,
}: {
  label: string;
  spent: bigint;
  cap: bigint;
  spentLabel: string;
  capLabel: string;
  estimated: boolean;
  resetsLabel?: string;
}) {
  const pm = spentPerMille(spent, cap);
  const filled = filledSegments(pm);
  const tone = pm >= 1000 ? 'bg-danger' : pm >= 800 ? 'bg-caution' : 'bg-accent';
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-body font-semibold text-ink">{label}</span>
        <span className="text-fine text-ink-2 tabular-nums">
          <span className="font-semibold text-ink">{spentLabel}</span> of {capLabel} USDC today
          {estimated && (
            <span className="ml-2 rounded-control border border-rule-strong px-1.5 py-px text-[0.6875rem] font-semibold tracking-[0.06em] text-ink-2 uppercase">
              estimated
            </span>
          )}
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${label}: ${spentLabel} of ${capLabel} USDC spent today`}
        aria-valuemin={0}
        aria-valuemax={1000}
        aria-valuenow={pm}
        className="grid grid-cols-20 gap-[3px]"
      >
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className={`animate-fade-in h-3.5 rounded-[2px] ${i < filled ? tone : 'bg-paper-sunk'}`}
            style={{ animationDelay: `${i * 18}ms` }}
          />
        ))}
      </div>
      {resetsLabel !== undefined && <p className="text-fine text-ink-3">{resetsLabel}</p>}
    </div>
  );
}
