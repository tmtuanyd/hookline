import type { LaneAttempt } from '@hookline/core';
import { describe, expect, it } from 'vitest';
import { buildLane, computeStats, hookPath, tally } from './lane-model.ts';

const T0 = Date.parse('2026-01-01T00:00:00Z');
const iso = (ms: number): string => new Date(T0 + ms).toISOString();
const attempt = (overrides: Partial<LaneAttempt>): LaneAttempt => ({
  deliveryId: 'dlv_a',
  endpointId: 'ep_1',
  eventType: 'order.created',
  deliveryStatus: 'succeeded',
  number: 1,
  trigger: 'first',
  outcome: 'succeeded',
  statusCode: 200,
  startedAt: iso(0),
  durationMs: 100,
  retryAt: null,
  ...overrides,
});

describe('buildLane', () => {
  it('connects each attempt to the next one and the last to its planned retry', () => {
    const failed = { outcome: 'http_error', deliveryStatus: 'pending', statusCode: 500 } as const;
    const { marks, hooks } = buildLane([
      attempt({ ...failed, number: 2, startedAt: iso(3_000), retryAt: iso(12_000) }),
      attempt({ ...failed, number: 1, retryAt: iso(2_900) }),
    ]);
    expect(marks.map((mark) => mark.attempt.number)).toEqual([1, 2]);
    expect(marks.map((mark) => mark.outcome)).toEqual(['http_error', 'http_error']);
    expect(new Set([...marks, ...hooks].map((item) => item.row)).size).toBe(1);
    expect(hooks.map(({ fromMs, toMs, isScheduled }) => [fromMs - T0, toMs - T0, isScheduled])).toEqual([
      [100, 3_000, false],
      [3_100, 12_000, true],
    ]);
  });

  it('shows an unfinished attempt as lost once another one has started', () => {
    const inFlight = { outcome: 'in_flight', durationMs: null, deliveryStatus: 'delivering' } as const;
    const { marks } = buildLane([
      attempt(inFlight),
      attempt({ ...inFlight, number: 2, startedAt: iso(9_000) }),
    ]);
    expect(marks.map((mark) => [mark.outcome, mark.endMs === null])).toEqual([
      ['lost', false],
      ['in_flight', true],
    ]);
  });
});

it('plans nothing for a delivery that was given up while it waited', () => {
  const expired = attempt({ outcome: 'timeout', deliveryStatus: 'dead', retryAt: iso(12_000) });
  expect(buildLane([expired]).hooks).toEqual([]);
});

it.each([
  ['before the pause ends', 60_000, 60_000],
  ['after the pause ends', 1_000, 12_000],
])('places a retry that is planned %s at the later of the two times', (_, heldUntil, expected) => {
  const failed = { outcome: 'http_error', deliveryStatus: 'pending', statusCode: 500 } as const;
  const { hooks } = buildLane([attempt({ ...failed, retryAt: iso(12_000) })], T0 + heldUntil);
  expect(hooks.map((hook) => hook.toMs - T0)).toEqual([expected]);
});

describe('computeStats', () => {
  it('interpolates percentiles and ignores what has no result', () => {
    const attempts = [100, 200, 300, 400].map((durationMs, i) =>
      attempt({ deliveryId: `d${i}`, durationMs }),
    );
    attempts.push(
      attempt({ outcome: 'in_flight', durationMs: null }),
      attempt({ outcome: 'lost', durationMs: null }),
      attempt({ startedAt: iso(-60_000), durationMs: 9_999 }),
    );
    expect(computeStats(attempts, T0)).toEqual({ attempts: 4, succeeded: 4, p50: 250, p95: 385, p99: 397 });
  });
  it('has no percentiles without attempts', () => {
    expect(computeStats([], T0)).toEqual({ attempts: 0, succeeded: 0, p50: null, p95: null, p99: null });
  });
});

it('tallies attempts in slots aligned to the clock', () => {
  const attempts = [0, 1_999, 2_000].map((ms) => attempt({ startedAt: iso(ms) }));
  attempts.push(attempt({ startedAt: iso(2_500), outcome: 'timeout' }));
  expect(tally(attempts, 2_000)).toEqual([
    { atMs: T0, succeeded: 2, failed: 0 },
    { atMs: T0 + 2_000, succeeded: 1, failed: 1 },
  ]);
});

it('draws longer waits as higher hooks, up to a limit', () => {
  const top = (path: string): number => Number(path.split(/[MC ]/)[4]);
  expect(top(hookPath(0, 20, 40, 24))).toBeGreaterThan(top(hookPath(0, 80, 40, 24)));
  expect(top(hookPath(0, 500, 40, 24))).toBe(8);
});
