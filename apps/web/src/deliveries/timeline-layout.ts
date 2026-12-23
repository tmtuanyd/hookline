import type { AttemptSummary } from '@hookline/core';

export type TimelineStop = { key: string; x: number; attempt: AttemptSummary | null };
export type TimelineWait = { key: string; fromX: number; toX: number; waitMs: number; isPlanned: boolean };
export type Timeline = { stops: TimelineStop[]; waits: TimelineWait[] };

/** Longer waits are drawn at this length: a replay may come hours after the last attempt. */
const LONGEST_DRAWN_MS = 90_000;
const SHORTEST_SHARE = 0.55;

/**
 * Places the attempts of one delivery from 0 to 1. Waits are drawn with their
 * square root, so three seconds stay visible next to a minute while a growing
 * backoff still looks like one.
 */
export function layoutTimeline(attempts: readonly AttemptSummary[], plannedAt: string | null): Timeline {
  const starts = attempts.map((attempt) => ({
    attempt,
    startMs: Date.parse(attempt.startedAt),
    endMs: Date.parse(attempt.startedAt) + (attempt.durationMs ?? 0),
  }));
  const waits = starts
    .slice(1)
    .map((next, index) => Math.max(0, next.startMs - (starts[index]?.endMs ?? next.startMs)));
  const last = starts.at(-1);
  if (plannedAt !== null && last !== undefined) waits.push(Math.max(0, Date.parse(plannedAt) - last.endMs));

  const roots = waits.map((wait) => Math.sqrt(Math.min(wait, LONGEST_DRAWN_MS)));
  const mean = roots.reduce((sum, root) => sum + root, 0) / (roots.length || 1);
  const shares = roots.map((root) => Math.max(root, mean * SHORTEST_SHARE, 1));
  const total = shares.reduce((sum, share) => sum + share, 0);

  let position = 0;
  const xs = [0, ...shares.map((share) => (position += share / total))];
  return {
    stops: xs
      .map((x, index) => ({ key: String(index + 1), x, attempt: attempts[index] ?? null }))
      .slice(0, waits.length + 1),
    waits: waits.map((waitMs, index) => ({
      key: String(index + 1),
      fromX: xs[index] ?? 0,
      toX: xs[index + 1] ?? 1,
      waitMs,
      isPlanned: index >= attempts.length - 1,
    })),
  };
}
