import type { AttemptSummary } from '@hookline/core';
import { expect, it } from 'vitest';
import { layoutTimeline } from './timeline-layout.ts';

const START = Date.parse('2026-01-01T00:00:00.000Z');
const attempt = (number: number, atMs: number, durationMs = 100): AttemptSummary => ({
  number,
  trigger: number === 1 ? 'first' : 'retry',
  outcome: 'http_error',
  statusCode: 500,
  startedAt: new Date(START + atMs).toISOString(),
  durationMs,
  retryAt: null,
});

it('draws growing waits as growing distances and measures them from the end of an attempt', () => {
  const { stops, waits } = layoutTimeline(
    [attempt(1, 0), attempt(2, 3_100), attempt(3, 12_200), attempt(4, 39_300)],
    null,
  );
  expect(waits.map((wait) => wait.waitMs)).toEqual([3_000, 9_000, 27_000]);
  const lengths = waits.map((wait) => wait.toX - wait.fromX);
  expect(lengths).toEqual(lengths.toSorted((a, b) => a - b));
  expect(stops.map((stop) => stop.attempt?.number)).toEqual([1, 2, 3, 4]);
  expect(stops[0]?.x).toBe(0);
  expect(stops.at(-1)?.x).toBeCloseTo(1);
});

it('adds a stop without an attempt for a planned retry', () => {
  const { stops, waits } = layoutTimeline([attempt(1, 0)], new Date(START + 2_100).toISOString());
  expect(stops).toHaveLength(2);
  expect(stops[1]?.attempt).toBeNull();
  expect(waits).toMatchObject([{ waitMs: 2_000, isPlanned: true }]);
});

it('keeps a retry visible next to a replay that came hours later', () => {
  const { waits } = layoutTimeline([attempt(1, 0), attempt(2, 1_000), attempt(3, 8 * 3_600_000)], null);
  expect((waits[0]?.toX ?? 0) - (waits[0]?.fromX ?? 0)).toBeGreaterThan(0.15);
});

it('still shows the backoff growing when a replay came hours later', () => {
  const { waits } = layoutTimeline(
    [attempt(1, 0), attempt(2, 3_100), attempt(3, 30_200), attempt(4, 8 * 3_600_000)],
    null,
  );
  const [first, second] = waits.map((wait) => wait.toX - wait.fromX);
  expect(second).toBeGreaterThan((first ?? 1) * 1.2);
});

it('copes with one attempt and with none', () => {
  expect(layoutTimeline([attempt(1, 0)], null)).toMatchObject({ stops: [{ x: 0 }], waits: [] });
  expect(layoutTimeline([], null).waits).toEqual([]);
});
