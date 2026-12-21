/**
 * Test plan as it.todo entries. Replace each todo with a real test.
 *
 * Roadmap: R3.12 · Status: scaffold.
 */
import { describe, it } from 'vitest';

describe('receipt state machine', () => {
  it.todo('allows every transition in RECEIPT_TRANSITIONS');
  it.todo('rejects every other transition');
  it.todo('final states have no outgoing transitions');
  it.todo('reconcileOnStartup picks up queued, signing, submitted and unknown receipts');
  it.todo('receipts never store query strings');
});
