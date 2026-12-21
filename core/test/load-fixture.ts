/**
 * Recorded 402 fixtures as real Responses for adapter tests. The JSON files are imported, never written,
 * so core needs no Node APIs (core runs in the PWA, the extension worker and Node).
 *
 * Roadmap: R3.04
 */
import mppCharge402 from './fixtures/mpp-charge-402.json' with { type: 'json' };
import x402V2Paid200 from './fixtures/x402-v2-paid-200.json' with { type: 'json' };
import x402V2Paid402 from './fixtures/x402-v2-paid-402.json' with { type: 'json' };
import x402V2Required from './fixtures/x402-v2-402.json' with { type: 'json' };

export interface RecordedResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const FIXTURES = {
  'x402-v2-402.json': x402V2Required,
  'x402-v2-paid-200.json': x402V2Paid200,
  'x402-v2-paid-402.json': x402V2Paid402,
  'mpp-charge-402.json': mppCharge402,
} satisfies Record<string, RecordedResponse>;

export type FixtureName = keyof typeof FIXTURES;

/** A deep copy, so a test can never change the shared recording. */
export function readFixture(name: FixtureName): RecordedResponse {
  return structuredClone(FIXTURES[name]) as RecordedResponse;
}

export function toResponse(rec: RecordedResponse): Response {
  return new Response(rec.body === '' ? null : rec.body, {
    status: rec.status,
    headers: rec.headers,
  });
}

export function fixtureResponse(name: FixtureName): Response {
  return toResponse(readFixture(name));
}
