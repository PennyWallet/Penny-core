/**
 * Revoke, seen from the device (F7, R7.01). After the PWA removes a device's rule, that device's next payment
 * fails in simulation with `Error(Auth, InvalidAction)`. An over-cap payment fails the same way, so the error
 * alone proves nothing: only when the chain also says this device's rule is gone is the device marked revoked
 * and the error replaced with DEVICE_REVOKED. Any doubt (another error, the rule still there, the chain
 * unreadable) returns the original error untouched.
 *
 * Roadmap: R7.01 · Req: L4
 */
import { PennyError } from '../errors.js';
import type { RuleReader } from '../pairing/pairing.js';
import type { Store } from '../storage/types.js';
import type { DeviceKey } from '../types.js';

const AUTH_REFUSED = /Error\(Auth, InvalidAction\)/;

function causeText(e: unknown): string {
  let text = '';
  for (let c: unknown = e, i = 0; c instanceof Error && i < 5; c = c.cause, i++) {
    text += ` ${c.message}`;
  }
  return text;
}

export async function revokedOrSame(
  e: unknown,
  deps: {
    contractId: string;
    device: DeviceKey;
    rules: RuleReader;
    devices: Pick<Store['devices'], 'put'>;
  },
): Promise<unknown> {
  if (!(e instanceof PennyError) || !AUTH_REFUSED.test(causeText(e))) return e;
  let rule: unknown;
  try {
    rule = await deps.rules.getRule(deps.contractId, deps.device.contextRuleId);
  } catch {
    return e;
  }
  if (rule !== undefined) return e;
  await deps.devices.put({ ...deps.device, revoked: true });
  const what = deps.device.surface === 'web' ? 'browser' : deps.device.surface;
  return new PennyError(
    'DEVICE_REVOKED',
    `This ${what} was disconnected from your wallet. Set it up again to pay.`,
    e.requestId === undefined ? { cause: e } : { requestId: e.requestId, cause: e },
  );
}
