import type { Delivery, LaneAttempt } from '@hookline/core';
import { describe, expect, it } from 'vitest';
import { applyAttempt, mergeAttempts, pruneAttempts } from './attempts.ts';

const T0 = Date.parse('2026-01-01T00:00:00Z');
const iso = (ms: number): string => new Date(T0 + ms).toISOString();
const attempt = (overrides: Partial<LaneAttempt> = {}): LaneAttempt => ({
  deliveryId: 'dlv_1',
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
const inFlight = attempt({
  outcome: 'in_flight',
  durationMs: null,
  statusCode: null,
  deliveryStatus: 'delivering',
});

describe('mergeAttempts', () => {
  it('accepts repeats and late messages without going backwards', () => {
    const merged = mergeAttempts(mergeAttempts(new Map(), [inFlight]), [attempt()]);
    expect([...merged.values()]).toEqual([attempt()]);
    // The same object back means React has nothing to render.
    expect(mergeAttempts(merged, [inFlight, attempt()])).toBe(merged);
    const started = mergeAttempts(new Map(), [inFlight]);
    expect(mergeAttempts(started, [{ ...inFlight }])).toBe(started);
  });
});

describe('pruneAttempts', () => {
  it('keeps an old attempt while its retry is still ahead', () => {
    const waiting = attempt({ deliveryId: 'dlv_2', outcome: 'http_error', retryAt: iso(90_000) });
    const kept = pruneAttempts(mergeAttempts(new Map(), [attempt(), waiting]), T0 + 60_000);
    expect([...kept.values()]).toEqual([waiting]);
  });
});

describe('applyAttempt', () => {
  const delivery: Delivery = {
    id: 'dlv_1',
    eventId: 'evt_1',
    eventType: 'order.created',
    endpointId: 'ep_1',
    endpointName: 'Ledger',
    status: 'pending',
    deadReason: null,
    simulated: true,
    createdAt: iso(0),
    finishedAt: null,
    nextAttemptAt: iso(0),
    attemptsLeft: 5,
    attempts: [],
  };

  it('moves a row through its life', () => {
    const started = applyAttempt(delivery, inFlight);
    expect(started).toMatchObject({ status: 'delivering', finishedAt: null });
    const finished = applyAttempt(started, attempt());
    expect(finished).toMatchObject({ status: 'succeeded', finishedAt: iso(100) });
    expect(applyAttempt(finished, inFlight)).toBe(finished);
  });

  it('leaves other deliveries alone', () => {
    expect(applyAttempt(delivery, attempt({ deliveryId: 'dlv_9' }))).toBe(delivery);
  });

  it('does not let an earlier attempt overwrite the state of a later one', () => {
    const second = applyAttempt(delivery, attempt({ number: 2 }));
    const first = applyAttempt(second, attempt({ outcome: 'timeout', deliveryStatus: 'pending' }));
    expect(first).toMatchObject({ status: 'succeeded' });
    expect(first.attempts.map((item) => item.number)).toEqual([1, 2]);
  });
});
