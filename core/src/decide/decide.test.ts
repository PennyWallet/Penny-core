/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.08 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('decide() — one test per rule, first match wins', () => {
  it.todo('1 denies wrong_network');
  it.todo('2 denies unsupported_asset (matched by SAC contract ID)');
  it.todo('3 denies expired');
  it.todo('4 denies device_revoked');
  it.todo('5 denies insufficient_funds when amount > balance - reserved (boundary == and +1)');
  it.todo('6 denies over_cap when amount > capRemaining - reserved (boundary == and +1)');
  it.todo('7 denies site_budget_exceeded (boundary == and +1)');
  it.todo('8 denies site_muted while mutedUntil > now');
  it.todo('9 asks untrusted_site for new sites and expired trust');
  it.todo('10 asks over_autopay above the auto-pay limit (boundary == and +1)');
  it.todo('11 asks rate_limited within 10 s of the last auto-payment');
  it.todo('12 returns auto otherwise');
  it.todo('earlier rules win over later ones (e.g. revoked beats untrusted)');
  it.todo('is pure: same input, same output, no I/O');
});
