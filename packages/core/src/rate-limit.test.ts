import { expect, it } from 'vitest';
import { decideRateLimit } from './rate-limit.js';

const rate = { limit: 5, windowMs: 1_000 };

function countAllowed(times: number[]): number {
  let arrival: number | null = null;
  let allowed = 0;
  for (const now of times) {
    const decision = decideRateLimit(arrival, now, rate);
    if (!decision.allowed) continue;
    allowed += 1;
    arrival = decision.theoreticalArrivalMs;
  }
  return allowed;
}

it('allows a burst up to the limit and then the steady rate', () => {
  expect(countAllowed(Array.from({ length: 20 }, () => 0))).toBe(5);
  expect(countAllowed([0, 0, 0, 0, 0, 199, 200, 201, 400])).toBe(7);
});

it('does not allow a double burst around a window edge', () => {
  const edge = [...Array.from({ length: 5 }, () => 990), ...Array.from({ length: 5 }, () => 1_010)];
  expect(countAllowed(edge)).toBe(5);
});

it('says how long to wait and how much is left', () => {
  expect(decideRateLimit(null, 0, rate)).toMatchObject({ allowed: true, remaining: 4 });
  expect(decideRateLimit(1_000, 0, rate)).toEqual({ allowed: false, remaining: 0, retryAfterMs: 200 });
});
