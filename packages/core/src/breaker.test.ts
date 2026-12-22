import { describe, expect, it } from 'vitest';
import { availableSlots, CLOSED_BREAKER, onClaimed, recordAttempt, type Breaker } from './breaker.js';

const config = { failureThreshold: 3, cooldownMs: 10_000, cooldownFactor: 2, maxCooldownMs: 30_000 };
const now = new Date('2026-01-01T00:00:00Z');
const later = (ms: number): Date => new Date(now.getTime() + ms);
const slots = (breaker: Breaker, inFlight: number, at = now): number =>
  availableSlots({ breaker, inFlight, maxInFlight: 5, now: at });

function fail(breaker: Breaker, times: number): Breaker {
  return times === 0 ? breaker : fail(recordAttempt(breaker, 'failure', now, config), times - 1);
}

describe('circuit breaker', () => {
  it('opens after the threshold of failures in a row', () => {
    expect(fail(CLOSED_BREAKER, 2)).toEqual({ state: 'closed', consecutiveFailures: 2 });
    expect(fail(CLOSED_BREAKER, 3)).toEqual({ state: 'open', openCount: 1, openUntil: later(10_000) });
  });

  it('starts counting again after a success', () => {
    const recovered = recordAttempt(fail(CLOSED_BREAKER, 2), 'success', now, config);
    expect(fail(recovered, 2).state).toBe('closed');
  });

  it('allows nothing while open, then exactly one probe', () => {
    const open = fail(CLOSED_BREAKER, 3);
    expect(slots(open, 0, later(9_999))).toBe(0);
    expect(slots(open, 0, later(10_000))).toBe(1);
    const probing = onClaimed(open);
    expect(probing).toEqual({ state: 'half_open', openCount: 1 });
    expect(slots(probing, 1)).toBe(0);
    // The worker that held the probe died: the next one may try.
    expect(slots(probing, 0)).toBe(1);
  });

  it('closes when the probe succeeds and waits longer each time it fails', () => {
    const probing: Breaker = { state: 'half_open', openCount: 1 };
    expect(recordAttempt(probing, 'success', now, config)).toBe(CLOSED_BREAKER);
    expect(recordAttempt(probing, 'failure', now, config)).toMatchObject({ openUntil: later(20_000) });
    expect(recordAttempt({ state: 'half_open', openCount: 9 }, 'failure', now, config)).toMatchObject({
      openUntil: later(30_000),
    });
  });

  it('ignores results of requests that started before it opened', () => {
    const open = fail(CLOSED_BREAKER, 3);
    expect(recordAttempt(open, 'failure', now, config)).toBe(open);
    expect(recordAttempt(open, 'success', now, config)).toBe(open);
  });

  it('limits requests in flight while closed', () => {
    expect(slots(CLOSED_BREAKER, 2)).toBe(3);
    expect(slots(CLOSED_BREAKER, 7)).toBe(0);
  });
});
