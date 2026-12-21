/**
 * The 6-character pairing code, large and readable: two groups of three in the mono face, each character in
 * its own cell so the user can compare it character by character with the code on the device.
 *
 * Roadmap: R5.02, R5.07 · Req: L2
 */
export function PairingCode({ code, label = 'Pairing code' }: { code: string; label?: string }) {
  const chars = code.toUpperCase().split('');
  return (
    <div className="space-y-2">
      <p className="label">{label}</p>
      <p
        aria-label={`${label}: ${chars.join(' ')}`}
        className="flex items-center gap-1.5 font-mono text-[2rem] leading-none tabular-nums text-ink sm:text-[2.5rem]"
      >
        {chars.map((c, i) => (
          <span key={i} aria-hidden="true" className="contents">
            {i === 3 && <span className="mx-1 h-px w-3 bg-rule-strong" />}
            <span className="flex h-14 w-10 items-center justify-center rounded-control border border-rule-strong bg-paper-raised sm:h-16 sm:w-12">
              {c}
            </span>
          </span>
        ))}
      </p>
    </div>
  );
}
