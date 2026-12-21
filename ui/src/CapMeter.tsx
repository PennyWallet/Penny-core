/**
 * Spent / cap for one device today, with an 'estimated' label when the numbers come from local receipts
 * instead of the chain (B9). Amount labels are formatted by the caller; the bar uses the raw bigints.
 *
 * Roadmap: R5.02 · Req: L3
 */

/** Per-mille of `cap` spent, clamped to 0..1000. Integer maths: these are money amounts. */
export function spentPerMille(spent: bigint, cap: bigint): number {
  if (cap <= 0n) return 1000;
  const pm = (spent * 1000n) / cap;
  return pm < 0n ? 0 : pm > 1000n ? 1000 : Number(pm);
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
  const tone = pm >= 1000 ? 'bg-red-600' : pm >= 800 ? 'bg-amber-500' : 'bg-orange-700';
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-stone-600">
          {spentLabel} of {capLabel} USDC today
          {estimated && (
            <span className="ml-1.5 rounded bg-stone-200 px-1.5 py-0.5 text-xs text-stone-700">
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
        className="h-2 overflow-hidden rounded-full bg-stone-200"
      >
        <div className={`h-full ${tone}`} style={{ width: `${pm / 10}%` }} />
      </div>
      {resetsLabel !== undefined && <p className="text-xs text-stone-500">{resetsLabel}</p>}
    </div>
  );
}
