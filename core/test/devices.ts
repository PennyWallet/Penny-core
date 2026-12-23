/**
 * A device mirror shared by unit tests (wallet, context, pipeline).
 *
 * Roadmap: R3.15
 */
import type { DeviceKey } from '../src/types.js';

export const DEVICE: DeviceKey = {
  id: 'dev-ext',
  walletId: 'CWALLET',
  contextRuleId: 2,
  publicKey: 'GAFDJKE6M6WVOE2UGX67EIIYP5HXL7625W5DIYXJTFKX7R4VQIF2YFVX',
  surface: 'extension',
  label: 'Chrome',
  capPerPeriod: 50_000_000n,
  periodSeconds: 86_400,
  siteBudgetPerDay: 10_000_000n,
  revoked: false,
  createdAt: 0,
};
