/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.10 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('payment queue', () => {
  it.todo('runs one payment at a time per device');
  it.todo('runs different devices independently');
  it.todo('reserves queued amounts');
  it.todo('releases reservations on settle and on failure');
  it.todo('3 simultaneous requests never exceed the cap together');
});
