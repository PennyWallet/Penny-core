/**
 * "2 min ago" style labels for receipts.
 *
 * Roadmap: R5.05, R9.19
 */
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export function timeAgo(then: number, now: number): string {
  const s = Math.round((then - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(s, 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86_400), 'day');
}
