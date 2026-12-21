/**
 * A device mirror shared by unit tests (wallet, context, pipeline).
 *
 * Roadmap: R3.15
 */
import type { DeviceKey } from '../src/types.js';

export const DEVICE: DeviceKey = {
  id: 'dev-ext',
  contextRuleId: 2,
  publicKey: 'GDEV',
  surface: 'extension',
  label: 'Chrome',
  capPerPeriod: 50_000_000n,
  periodSeconds: 86_400,
  siteBudgetPerDay: 10_000_000n,
  revoked: false,
  createdAt: 0,
};
