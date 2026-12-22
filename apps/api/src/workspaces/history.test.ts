import { DELIVERY_POLICIES, type ReceiverBehaviour } from '@hookline/core';
import { describe, expect, it } from 'vitest';
import { simulateEndpointHistory } from './history.js';

const now = new Date('2026-01-01T12:00:00Z');
const policy = DELIVERY_POLICIES.demo;

/** A small seeded generator, so a failure can be repeated. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

function simulate(receiver: ReceiverBehaviour) {
  const events = Array.from({ length: 60 }, (_, i) => ({
    id: `evt_${i}`,
    type: 'order.created',
    at: new Date(now.getTime() - (60 - i) * 60_000),
  }));
  const endpoint = { id: 'ep_1', receiver, eventTypes: [], outageAt: new Date(now.getTime() - 20 * 60_000) };
  return simulateEndpointHistory({ endpoint, events, policy, now, random: seeded(7) });
}

describe('simulated history', () => {
  it.each(['healthy', 'flaky', 'slow', 'recovering', 'failing', 'timeout'] as const)(
    'obeys the queue rules: %s',
    (receiver) => {
      for (const delivery of simulate(receiver).deliveries) {
        expect(delivery.attempts.length + delivery.attemptsLeft).toBe(policy.maxAttempts);
        expect(delivery.attempts.map((attempt) => attempt.number)).toEqual(
          delivery.attempts.map((_, i) => i + 1),
        );
        for (const [i, attempt] of delivery.attempts.entries()) {
          expect(attempt.startedAt.getTime() + attempt.durationMs).toBeLessThan(now.getTime());
          const previous = delivery.attempts[i - 1];
          if (previous?.retryAt) expect(attempt.startedAt >= previous.retryAt).toBe(true);
        }
        if (delivery.end?.status === 'dead') expect(delivery.attemptsLeft).toBe(0);
      }
    },
  );

  it('shows the outage of a recovering receiver and nothing dead after it', () => {
    const { deliveries, breaker } = simulate('recovering');
    expect(deliveries.some((delivery) => delivery.attempts.length > 1)).toBe(true);
    expect(deliveries.every((delivery) => delivery.end?.status === 'succeeded')).toBe(true);
    expect(breaker.state).toBe('closed');
  });

  it('fills the dead letters of a failing receiver', () => {
    const { deliveries } = simulate('failing');
    expect(deliveries.filter((delivery) => delivery.end?.status === 'dead').length).toBeGreaterThan(0);
  });
});
