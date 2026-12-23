import type { AttemptOutcome, LaneAttempt, Stats } from '@hookline/core';

/** What the live board draws for one endpoint. Times are epoch milliseconds; pixels come later. */
export type Mark = {
  key: string;
  attempt: LaneAttempt;
  startMs: number;
  /** Null while the request is in progress. */
  endMs: number | null;
  outcome: AttemptOutcome;
  row: number;
};

/** The wait between two attempts of one delivery: made, or still ahead. */
export type Hook = { key: string; fromMs: number; toMs: number; row: number; isScheduled: boolean };

export type LaneModel = { marks: Mark[]; hooks: Hook[] };

export const ROWS = 3;

/**
 * A delivery keeps one row for all its attempts, so its hooks run level and
 * nothing moves when older marks leave the board. The last character of an id
 * is random, which spreads deliveries evenly.
 */
export function rowOf(deliveryId: string): number {
  return deliveryId.charCodeAt(deliveryId.length - 1) % ROWS;
}

/**
 * `heldUntilMs` is the end of the endpoint's pause, if its circuit is open. A
 * planned retry cannot run before that, so its hook reaches at least that far.
 */
export function buildLane(attempts: readonly LaneAttempt[], heldUntilMs: number | null = null): LaneModel {
  const byDelivery = Map.groupBy(attempts, (attempt) => attempt.deliveryId);
  const marks: Mark[] = [];
  const hooks: Hook[] = [];
  for (const [deliveryId, own] of byDelivery) {
    const row = rowOf(deliveryId);
    const ordered = own.toSorted((a, b) => a.number - b.number);
    for (const [index, attempt] of ordered.entries()) {
      const next = ordered[index + 1];
      const key = `${deliveryId}:${attempt.number}`;
      const startMs = Date.parse(attempt.startedAt);
      // An attempt with a successor is over, even if the message that said so was lost with its worker.
      const outcome = attempt.outcome === 'in_flight' && next !== undefined ? 'lost' : attempt.outcome;
      const endMs = outcome === 'in_flight' ? null : startMs + (attempt.durationMs ?? 0);
      marks.push({ key, attempt, startMs, endMs, outcome, row });

      const fromMs = endMs ?? startMs;
      if (next !== undefined) {
        hooks.push({ key, fromMs, toMs: Date.parse(next.startedAt), row, isScheduled: false });
      } else if (attempt.retryAt !== null && attempt.deliveryStatus === 'pending') {
        hooks.push({
          key,
          fromMs,
          toMs: Math.max(Date.parse(attempt.retryAt), heldUntilMs ?? 0),
          row,
          isScheduled: true,
        });
      }
    }
  }
  marks.sort((a, b) => a.startMs - b.startMs);
  return { marks, hooks };
}

/** Percentiles interpolate like `percentile_cont` in Postgres, so live and stored numbers agree. */
export function computeStats(attempts: Iterable<LaneAttempt>, sinceMs: number): Stats {
  const durations: number[] = [];
  let total = 0;
  let succeeded = 0;
  for (const attempt of attempts) {
    if (attempt.outcome === 'in_flight' || attempt.outcome === 'lost') continue;
    if (Date.parse(attempt.startedAt) < sinceMs) continue;
    total += 1;
    if (attempt.outcome === 'succeeded') succeeded += 1;
    if (attempt.durationMs !== null) durations.push(attempt.durationMs);
  }
  durations.sort((a, b) => a - b);
  const [p50, p95, p99] = [0.5, 0.95, 0.99].map((rank) => percentile(durations, rank));
  return { attempts: total, succeeded, p50: p50 ?? null, p95: p95 ?? null, p99: p99 ?? null };
}

function percentile(sorted: readonly number[], rank: number): number | null {
  const position = (sorted.length - 1) * rank;
  const below = sorted[Math.floor(position)];
  const above = sorted[Math.ceil(position)];
  if (below === undefined || above === undefined) return null;
  return Math.round(below + (above - below) * (position - Math.floor(position)));
}

export type Tally = { atMs: number; succeeded: number; failed: number };

/** Attempts per time slot for the throughput strip. Slots are aligned to the clock, so bars never regroup. */
export function tally(attempts: Iterable<LaneAttempt>, slotMs: number): Tally[] {
  const slots = new Map<number, Tally>();
  for (const attempt of attempts) {
    if (attempt.outcome === 'in_flight') continue;
    const atMs = Math.floor(Date.parse(attempt.startedAt) / slotMs) * slotMs;
    const slot = slots.get(atMs) ?? { atMs, succeeded: 0, failed: 0 };
    if (attempt.outcome === 'succeeded') slot.succeeded += 1;
    else slot.failed += 1;
    slots.set(atMs, slot);
  }
  return [...slots.values()].sort((a, b) => a.atMs - b.atMs);
}

/** The path of a hook: up from the end of one attempt, over, and down into the next. */
export function hookPath(fromX: number, toX: number, y: number, maxHeight: number): string {
  const height = Math.min(maxHeight, 7 + (toX - fromX) * 0.16);
  // A cubic curve reaches three quarters of the way to its control points.
  const top = y - height / 0.75;
  return `M${round(fromX)} ${round(y)}C${round(fromX)} ${round(top)} ${round(toX)} ${round(top)} ${round(toX)} ${round(y)}`;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
