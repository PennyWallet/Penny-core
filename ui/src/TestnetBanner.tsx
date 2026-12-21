/**
 * 'Testnet only, unaudited' banner on every screen. Always visible: nobody should mistake test USDC for money.
 * Ink band with a signal-yellow mark: unmistakable without shouting. Never hide it or make it dismissable.
 *
 * Roadmap: R5.01
 */

export function TestnetBanner() {
  return (
    <div
      role="note"
      className="bg-ink px-4 py-2 text-center text-[0.75rem] leading-5 font-medium tracking-[0.01em] text-balance text-paper sm:text-[0.8125rem]"
    >
      <span
        aria-hidden="true"
        className="mr-2 inline-block size-1.5 -translate-y-px rotate-45 bg-signal align-middle"
      />
      <span className="text-signal">Stellar testnet only</span> · unaudited · test USDC has no value
    </div>
  );
}
