/**
 * Site rule updates after a decision (FLOW.md §4.3): trust for 30 days (E14), mute for 1 hour after
 * 3 rejections within an hour (E15), and the last auto-payment time for the 10 s rate limit (E1).
 * Pure: returns a new rule.
 *
 * Roadmap: R3.13 · Req: E1, E14, E15 · Design: FLOW.md §4.3
 */
import { DEFAULTS, type EpochMs, type SiteRule } from '../types.js';

export function blankRule(origin: string, now: EpochMs): SiteRule {
  return { origin, trusted: false, rejectCount: 0, updatedAt: now };
}

export function withTrust(rule: SiteRule | undefined, origin: string, now: EpochMs): SiteRule {
  return {
    ...(rule ?? blankRule(origin, now)),
    trusted: true,
    trustedUntil: now + DEFAULTS.trustDurationMs,
    updatedAt: now,
  };
}

/**
 * Counts a rejection. The window restarts when the previous update is over an hour old; the third
 * rejection inside the window mutes the site for an hour and resets the count.
 */
export function withRejection(rule: SiteRule | undefined, origin: string, now: EpochMs): SiteRule {
  const base = rule ?? blankRule(origin, now);
  const inWindow = rule !== undefined && now - rule.updatedAt < DEFAULTS.muteDurationMs;
  const count = (inWindow ? base.rejectCount : 0) + 1;
  if (count >= DEFAULTS.muteAfterRejections) {
    return { ...base, rejectCount: 0, mutedUntil: now + DEFAULTS.muteDurationMs, updatedAt: now };
  }
  return { ...base, rejectCount: count, updatedAt: now };
}

export function withAutoPay(rule: SiteRule | undefined, origin: string, now: EpochMs): SiteRule {
  return { ...(rule ?? blankRule(origin, now)), lastAutoPayAt: now, updatedAt: now };
}
