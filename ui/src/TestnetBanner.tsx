/**
 * 'Testnet only, unaudited' banner on every screen. Always visible: nobody should mistake test USDC for money.
 *
 * Roadmap: R5.01
 */

export function TestnetBanner() {
  return (
    <div
      role="note"
      className="bg-amber-300 px-4 py-1.5 text-center text-sm font-medium text-amber-950"
    >
      Stellar testnet only · unaudited · test USDC has no value
    </div>
  );
}
