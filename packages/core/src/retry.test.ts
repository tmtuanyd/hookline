import { describe, expect, it } from 'vitest';
import { DELIVERY_POLICIES, parseRetryAfterMs, retryCeilingMs, retryDelayMs } from './retry.js';

const retry = { baseMs: 1_000, factor: 3, maxMs: 20_000 };
const delay = (options: Partial<Parameters<typeof retryDelayMs>[0]>): number =>
  retryDelayMs({ failedAttempts: 1, retry, retryAfterMs: null, random: 0.5, ...options });

describe('retryDelayMs', () => {
  it('grows by the factor and stops at the maximum', () => {
    expect([1, 2, 3, 4, 9].map((failedAttempts) => retryCeilingMs(failedAttempts, retry))).toEqual([
      1_000, 3_000, 9_000, 20_000, 20_000,
    ]);
  });

  it('keeps jitter between half of the ceiling and the ceiling', () => {
    expect(delay({ failedAttempts: 2, random: 0 })).toBe(1_500);
    expect(delay({ failedAttempts: 2, random: 0.999_999 })).toBe(3_000);
  });

  it('waits longer when the receiver asks for it, but never beyond our maximum', () => {
    expect(delay({ retryAfterMs: 7_000 })).toBe(7_000);
    expect(delay({ retryAfterMs: 10 })).toBe(750);
    expect(delay({ retryAfterMs: 86_400_000 })).toBe(20_000);
  });
});

describe('parseRetryAfterMs', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  it.each([
    ['120', 120_000],
    ['Thu, 01 Jan 2026 00:00:30 GMT', 30_000],
    ['Wed, 31 Dec 2025 00:00:00 GMT', 0],
    ['-5', null],
    ['soon', null],
    ['', null],
  ])('reads %j', (header, expected) => {
    expect(parseRetryAfterMs(header, now)).toBe(expected);
  });
  it('treats a missing header as no wish', () => expect(parseRetryAfterMs(null, now)).toBeNull());
});

it('lets a delivery use every attempt before it is too old', () => {
  for (const policy of Object.values(DELIVERY_POLICIES)) {
    const longest = Array.from({ length: policy.maxAttempts - 1 }, (_, i) =>
      retryCeilingMs(i + 1, policy.retry),
    );
    const total = longest.reduce((sum, ms) => sum + ms, 0) + policy.maxAttempts * policy.timeoutMs;
    expect(total).toBeLessThan(policy.maxAgeMs);
  }
});
