/**
 * An amount, already formatted by the caller with core's `formatUsdc` (one formatter for the whole app; this
 * package imports only types from core). Tabular digits so columns of amounts line up.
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
    <span className={`tabular-nums ${className ?? ''}`}>
      {value} <span className="text-[0.8em] font-normal text-stone-500">{code}</span>
    </span>
  );
}
