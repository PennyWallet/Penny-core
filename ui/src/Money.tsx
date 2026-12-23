/**
 * An amount, already formatted by the caller with core's `formatUsdc` (one formatter for the whole app; this
 * package imports only types from core). Tabular lining digits so columns of amounts line up. The figure
 * inherits the surrounding face and size; wrap it in `.figure` (the display face) for headline amounts.
 *
 * Roadmap: R5.02
 */
export function Money({
  value,
  code = 'USDC',
  className,
}: {
  value: string;
  code?: string;
  className?: string;
}) {
  return (
    <span className={`whitespace-nowrap tabular-nums ${className ?? ''}`}>
      {value}{' '}
      <span className="font-sans text-[0.56em] font-semibold tracking-[0.08em] text-ink-3">
        {code}
      </span>
    </span>
  );
}
