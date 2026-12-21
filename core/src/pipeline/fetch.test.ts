/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.13 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('penny.fetch pipeline', () => {
  it.todo('returns non-402 responses untouched');
  it.todo('refuses non-GET when getOnly is set (UNSUPPORTED_METHOD)');
  it.todo('uses the final URL after redirects for origin and site rules');
  it.todo('never signs before approval');
  it.todo('signs once and stores the payload before sending');
  it.todo('retry resends the same signed payload');
  it.todo('price change on retry re-asks and never pays more silently');
  it.todo('settled but non-2xx becomes paid_not_delivered');
  it.todo('no response becomes unknown, reconciled by tx hash');
  it.todo('deny decisions never reach the signer');
});
