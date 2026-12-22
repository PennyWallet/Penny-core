/**
 * 'Testnet only, unaudited' banner on every screen. Always visible: nobody should mistake test USDC for money.
 * Night ledger (D27): a quiet band with a signal-yellow TESTNET badge. Never hide it or make it dismissable.
 *
 * Roadmap: R5.01, R5.16
 */

export function TestnetBanner() {
  return (
    <div
      role="note"
      className="flex items-center justify-center gap-2 border-b border-rule bg-paper-raised px-4 py-2 text-center text-[0.75rem] leading-5 text-balance text-ink-2 sm:text-[0.8125rem]"
    >
      <span className="rounded-[4px] bg-signal px-1.5 py-px font-mono text-[0.6875rem] font-semibold tracking-[0.06em] text-on-accent">
        TESTNET
      </span>
      <span>
        <span className="sr-only">Stellar testnet only · </span>Unaudited · test USDC has no value
      </span>
    </div>
  );
}
