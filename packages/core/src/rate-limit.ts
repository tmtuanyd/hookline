export type RateLimit = { limit: number; windowMs: number };
export type RateLimitDecision =
  | { allowed: true; remaining: number; theoreticalArrivalMs: number }
  | { allowed: false; remaining: 0; retryAfterMs: number };

/**
 * GCRA, a token bucket that stores one number per key: the time at which the
 * bucket would be full again. It allows a burst of `limit` and then a steady
 * `limit / windowMs`, without the double burst a fixed window lets through at
 * its edge.
 */
export function decideRateLimit(
  storedArrivalMs: number | null,
  nowMs: number,
  { limit, windowMs }: RateLimit,
): RateLimitDecision {
  const intervalMs = windowMs / limit;
  const theoreticalArrivalMs = Math.max(storedArrivalMs ?? nowMs, nowMs) + intervalMs;
  const allowedFromMs = theoreticalArrivalMs - windowMs;
  if (allowedFromMs > nowMs)
    return { allowed: false, remaining: 0, retryAfterMs: Math.ceil(allowedFromMs - nowMs) };
  return { allowed: true, remaining: Math.floor((nowMs - allowedFromMs) / intervalMs), theoreticalArrivalMs };
}
