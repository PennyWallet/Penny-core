/**
 * What a caller's request may take along when a redirect leads to another site. Headers like `Authorization` or
 * `X-Api-Key` were meant for the site the caller named, so only harmless ones go to a different origin.
 *
 * Roadmap: R9.38 · Req: PAY6 · Design: Decision.md D39
 */
const SAFE_HEADERS = ['accept', 'accept-language'] as const;

export const sameOrigin = (a: string, b: string): boolean =>
  new URL(a).origin === new URL(b).origin;

/** Only the headers that are safe to show another site. */
export function headersForOtherSite(headers: RequestInit['headers']): Headers {
  const from = new Headers(headers);
  const out = new Headers();
  for (const name of SAFE_HEADERS) {
    const value = from.get(name);
    if (value !== null) out.set(name, value);
  }
  return out;
}
