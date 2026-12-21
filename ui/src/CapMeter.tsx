/**
 * Spent / cap for one device today, with an 'estimated' label when the numbers come from local receipts
 * instead of the chain (B9). Amount labels are formatted by the caller; the bar uses the raw bigints.
 * Drawn as a ruler (square ends, quarter ticks), not a rounded pill: it measures money against a limit.
 *
 * Roadmap: R5.02 · Req: L3
 */

/** Per-mille of `cap` spent, clamped to 0..1000. Integer maths: these are money amounts. */
export function spentPerMille(spent: bigint, cap: bigint): number {
  if (cap <= 0n) return 1000;
  const pm = (spent * 1000n) / cap;
  return pm < 0n ? 0 : pm > 1000n ? 1000 : Number(pm);
}

const TICKS = [250, 500, 750] as const;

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
        className="relative h-2 overflow-hidden bg-paper-sunk shadow-[inset_0_0_0_1px_var(--color-rule)]"
      >
        <div
          className={`animate-meter-fill h-full origin-left ${tone} transition-[width] duration-(--duration-meter) ease-(--ease-out)`}
          style={{ width: `${pm / 10}%` }}
        />
        {TICKS.map((t) => (
          <span
            key={t}
            aria-hidden="true"
            className="absolute inset-y-0 w-px bg-paper-raised/80"
            style={{ left: `${t / 10}%` }}
          />
        ))}
      </div>
      {resetsLabel !== undefined && <p className="text-fine text-ink-3">{resetsLabel}</p>}
    </div>
  );
}
