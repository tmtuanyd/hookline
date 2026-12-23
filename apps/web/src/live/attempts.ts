import type { AttemptSummary, Delivery, LaneAttempt } from '@hookline/core';

/** Attempts of the last minutes, by delivery and attempt number. */
export type AttemptMap = ReadonlyMap<string, LaneAttempt>;

export const attemptKey = (attempt: Pick<LaneAttempt, 'deliveryId' | 'number'>): string =>
  `${attempt.deliveryId}:${attempt.number}`;

/**
 * Merges attempts from the stream. Messages can repeat and arrive out of order
 * after a reconnect, so a result never goes back to "in flight".
 */
export function mergeAttempts(current: AttemptMap, incoming: readonly LaneAttempt[]): AttemptMap {
  let next: Map<string, LaneAttempt> | null = null;
  for (const attempt of incoming) {
    const key = attemptKey(attempt);
    if (!supersedes(attempt, (next ?? current).get(key))) continue;
    next ??= new Map(current);
    next.set(key, attempt);
  }
  return next ?? current;
}

function supersedes(incoming: AttemptSummary, known: AttemptSummary | undefined): boolean {
  if (known === undefined) return true;
  return known.outcome === 'in_flight' && incoming.outcome !== 'in_flight';
}

/** Forgets attempts that ended before `sinceMs` and that no scheduled retry still points back to. */
export function pruneAttempts(current: AttemptMap, sinceMs: number): AttemptMap {
  const isOld = (attempt: LaneAttempt): boolean =>
    Date.parse(attempt.startedAt) + (attempt.durationMs ?? 0) < sinceMs &&
    (attempt.retryAt === null || Date.parse(attempt.retryAt) < sinceMs);
  const kept = [...current].filter(([, attempt]) => !isOld(attempt));
  return kept.length === current.size ? current : new Map(kept);
}

/** Applies a live attempt to a delivery that a list already shows. */
export function applyAttempt(delivery: Delivery, attempt: LaneAttempt): Delivery {
  if (delivery.id !== attempt.deliveryId) return delivery;
  const known = delivery.attempts.find((other) => other.number === attempt.number);
  if (!supersedes(attempt, known)) return delivery;
  const attempts = [...delivery.attempts.filter((other) => other.number !== attempt.number), attempt].sort(
    (a, b) => a.number - b.number,
  );
  const isLatest = attempts.at(-1)?.number === attempt.number;
  if (!isLatest) return { ...delivery, attempts };
  const isFinished = attempt.deliveryStatus === 'succeeded' || attempt.deliveryStatus === 'dead';
  return {
    ...delivery,
    attempts,
    status: attempt.deliveryStatus,
    nextAttemptAt: attempt.retryAt,
    finishedAt: isFinished
      ? new Date(Date.parse(attempt.startedAt) + (attempt.durationMs ?? 0)).toISOString()
      : null,
    deadReason: attempt.deliveryStatus === 'dead' ? (delivery.deadReason ?? deadReasonOf(attempt)) : null,
  };
}

function deadReasonOf(attempt: AttemptSummary): Delivery['deadReason'] {
  if (attempt.outcome === 'blocked') return 'blocked';
  return attempt.statusCode === 410 ? 'endpoint_gone' : 'exhausted';
}
