import {
  availableSlots,
  CLOSED_BREAKER,
  nextStep,
  onClaimed,
  planReceiverReply,
  recordAttempt,
  RECOVERY_MS,
  retryDelayMs,
  verdictOf,
  type AttemptResult,
  type AttemptTrigger,
  type Breaker,
  type DeadReason,
  type DeliveryPolicy,
  type ReceiverBehaviour,
} from '@hookline/core';

/**
 * Works out what would have happened to a list of events if this workspace had
 * existed for the last hour. It runs the worker's own rules for retries and
 * circuit breaking against the rules of the built-in receivers, so the sample
 * history cannot show anything the real queue would not do.
 */

export type HistoryEndpoint = {
  id: string;
  receiver: ReceiverBehaviour;
  eventTypes: readonly string[];
  /** When a `recovering` receiver went down in the past. */
  outageAt: Date;
};
export type HistoryEvent = { id: string; type: string; at: Date };

export type SimulatedAttempt = {
  number: number;
  trigger: AttemptTrigger;
  startedAt: Date;
  durationMs: number;
  result: AttemptResult;
  responseBody: string | null;
  retryAt: Date | null;
};

export type SimulatedDelivery = {
  eventId: string;
  endpointId: string;
  createdAt: Date;
  attempts: SimulatedAttempt[];
  attemptsLeft: number;
  dueAt: Date;
  end: { status: 'succeeded' } | { status: 'dead'; reason: DeadReason } | null;
  finishedAt: Date | null;
};

export function simulateEndpointHistory(options: {
  endpoint: HistoryEndpoint;
  events: readonly HistoryEvent[];
  policy: DeliveryPolicy;
  now: Date;
  random: () => number;
}): { deliveries: SimulatedDelivery[]; breaker: Breaker } {
  const { endpoint, policy, now, random } = options;
  const deliveries = options.events
    .filter((event) => endpoint.eventTypes.length === 0 || endpoint.eventTypes.includes(event.type))
    .map(
      (event): SimulatedDelivery => ({
        eventId: event.id,
        endpointId: endpoint.id,
        createdAt: event.at,
        attempts: [],
        attemptsLeft: policy.maxAttempts,
        dueAt: event.at,
        end: null,
        finishedAt: null,
      }),
    );

  let breaker = CLOSED_BREAKER;
  let clock = new Date(0);
  for (;;) {
    const next = earliestDue(deliveries);
    if (next === null) break;
    const startedAt = latest(clock, next.dueAt, breaker.state === 'open' ? breaker.openUntil : next.dueAt);
    if (availableSlots({ breaker, inFlight: 0, maxInFlight: 1, now: startedAt }) === 0) break;
    const { result, durationMs, responseBody } = attempt(endpoint, policy, startedAt, random);
    const finishedAt = new Date(startedAt.getTime() + durationMs);
    // Whatever would not have finished by now is left for the real worker.
    if (finishedAt >= now) break;

    breaker = recordAttempt(onClaimed(breaker), verdictOf(result), finishedAt, policy.breaker);
    next.attemptsLeft -= 1;
    const step = nextStep(result, next.attemptsLeft);
    const retryAt =
      step.step === 'retry'
        ? new Date(
            finishedAt.getTime() +
              retryDelayMs({
                failedAttempts: policy.maxAttempts - next.attemptsLeft,
                retry: policy.retry,
                retryAfterMs: step.retryAfterMs,
                random: random(),
              }),
          )
        : null;
    next.attempts.push({
      number: next.attempts.length + 1,
      trigger: next.attempts.length === 0 ? 'first' : 'retry',
      startedAt,
      durationMs,
      result,
      responseBody,
      retryAt,
    });
    if (retryAt !== null) next.dueAt = retryAt;
    if (step.step === 'done') next.end = { status: 'succeeded' };
    if (step.step === 'dead') next.end = { status: 'dead', reason: step.reason };
    if (step.step !== 'retry') next.finishedAt = finishedAt;
    // Attempts may overlap while the circuit is closed. A probe runs alone.
    clock = breaker.state === 'closed' ? startedAt : finishedAt;
  }
  return { deliveries, breaker };
}

function attempt(
  endpoint: HistoryEndpoint,
  policy: DeliveryPolicy,
  at: Date,
  random: () => number,
): { result: AttemptResult; durationMs: number; responseBody: string | null } {
  // Before its past outage a recovering receiver was fine; `changedAt` only knows "down since".
  const changedAt = at < endpoint.outageAt ? new Date(at.getTime() - RECOVERY_MS) : endpoint.outageAt;
  const reply = planReceiverReply({ behaviour: endpoint.receiver, changedAt, now: at, random });
  if (reply.kind === 'hang') {
    return {
      result: { outcome: 'timeout', error: `No response within ${policy.timeoutMs / 1000} s` },
      durationMs: policy.timeoutMs,
      responseBody: null,
    };
  }
  const isSuccess = reply.error === null;
  return {
    result: { outcome: isSuccess ? 'succeeded' : 'http_error', statusCode: reply.statusCode, retryAfterMs: null },
    durationMs: reply.delayMs + 2 + Math.round(random() * 4),
    responseBody: receiverBody(reply.error, false),
  };
}

/** The JSON a built-in receiver answers with. Shared with the receiver itself. */
export function receiverBody(error: string | null, isDuplicate: boolean): string {
  return JSON.stringify(error === null ? { received: true, duplicate: isDuplicate } : { error });
}

function earliestDue(deliveries: readonly SimulatedDelivery[]): SimulatedDelivery | null {
  let earliest: SimulatedDelivery | null = null;
  for (const delivery of deliveries) {
    if (delivery.end !== null) continue;
    if (earliest === null || delivery.dueAt < earliest.dueAt) earliest = delivery;
  }
  return earliest;
}

function latest(...dates: Date[]): Date {
  return new Date(Math.max(...dates.map((date) => date.getTime())));
}
