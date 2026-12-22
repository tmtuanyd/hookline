/** Everything the worker needs to know about how patient to be with an endpoint. */
export type DeliveryPolicy = {
  timeoutMs: number;
  maxAttempts: number;
  retry: { baseMs: number; factor: number; maxMs: number };
  breaker: { failureThreshold: number; cooldownMs: number; cooldownFactor: number; maxCooldownMs: number };
  maxInFlightPerEndpoint: number;
  /** A delivery that could not finish in this time, for example behind an open circuit, is given up. */
  maxAgeMs: number;
};

export type Plan = 'demo' | 'standard';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/**
 * The demo schedule runs in about a minute and a half so a visitor can watch a
 * delivery fail, back off and die. The standard schedule spans about two days,
 * in line with the Standard Webhooks advice to keep trying for several days.
 */
export const DELIVERY_POLICIES: Record<Plan, DeliveryPolicy> = {
  demo: {
    timeoutMs: 4 * SECOND,
    maxAttempts: 5,
    retry: { baseMs: 3 * SECOND, factor: 3, maxMs: MINUTE },
    breaker: { failureThreshold: 5, cooldownMs: 15 * SECOND, cooldownFactor: 2, maxCooldownMs: MINUTE },
    maxInFlightPerEndpoint: 5,
    maxAgeMs: 2 * HOUR,
  },
  standard: {
    timeoutMs: 15 * SECOND,
    maxAttempts: 10,
    retry: { baseMs: 5 * SECOND, factor: 6, maxMs: 12 * HOUR },
    breaker: { failureThreshold: 5, cooldownMs: 30 * SECOND, cooldownFactor: 2, maxCooldownMs: 30 * MINUTE },
    maxInFlightPerEndpoint: 10,
    maxAgeMs: 72 * HOUR,
  },
};

/** The longest a retry can wait after the given failed attempt (1-based), before jitter. */
export function retryCeilingMs(failedAttempts: number, retry: DeliveryPolicy['retry']): number {
  return Math.min(retry.baseMs * retry.factor ** (failedAttempts - 1), retry.maxMs);
}

/**
 * Exponential backoff with equal jitter: half of the ceiling is guaranteed, the
 * other half is random. Full jitter spreads load slightly better but can retry
 * almost at once, which is the one thing a struggling receiver does not need.
 *
 * `random` is a number in [0, 1), passed in so the function stays pure.
 */
export function retryDelayMs(options: {
  failedAttempts: number;
  retry: DeliveryPolicy['retry'];
  retryAfterMs: number | null;
  random: number;
}): number {
  const ceiling = retryCeilingMs(options.failedAttempts, options.retry);
  const jittered = Math.round(ceiling / 2 + (ceiling / 2) * options.random);
  // A receiver may ask for more time, but it may not park a delivery beyond our own maximum.
  const requested = Math.min(options.retryAfterMs ?? 0, options.retry.maxMs);
  return Math.max(jittered, requested);
}

/** Reads a Retry-After header, which is either a number of seconds or an HTTP date. */
export function parseRetryAfterMs(header: string | null, nowMs: number): number | null {
  if (header === null) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * SECOND;
  // Date.parse is lenient ("-5" is a year); an HTTP date always names a weekday.
  if (!/^[A-Z][a-z]{2}, /.test(value)) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs);
}
