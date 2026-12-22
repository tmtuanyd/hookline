import { decideRateLimit, type RateLimit } from '@hookline/core';
import { type Redis } from 'ioredis';
import type { Logger } from './logger.js';

export type RateLimitResult = { allowed: true; remaining: number } | { allowed: false; retryAfterMs: number };

/** An abstract class rather than an interface, so that Nest can use it as an injection token. */
export abstract class RateLimiter {
  abstract consume(key: string, rate: RateLimit): Promise<RateLimitResult>;
  abstract close(): Promise<void>;
}

const SWEEP_EVERY = 1_000;

/** Correct for one API instance. With several, each would allow the full limit. */
export class MemoryRateLimiter implements RateLimiter {
  readonly #arrivals = new Map<string, number>();
  #calls = 0;

  consume(key: string, rate: RateLimit): Promise<RateLimitResult> {
    const now = Date.now();
    this.#calls += 1;
    if (this.#calls % SWEEP_EVERY === 0) this.#sweep(now);
    const decision = decideRateLimit(this.#arrivals.get(key) ?? null, now, rate);
    if (!decision.allowed) return Promise.resolve({ allowed: false, retryAfterMs: decision.retryAfterMs });
    this.#arrivals.set(key, decision.theoreticalArrivalMs);
    return Promise.resolve({ allowed: true, remaining: decision.remaining });
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  #sweep(now: number): void {
    for (const [key, arrival] of this.#arrivals) if (arrival < now) this.#arrivals.delete(key);
  }
}

/** The same rule as `decideRateLimit`, run inside Redis so that concurrent instances cannot interleave. */
const GCRA_SCRIPT = `
local time = redis.call('TIME')
local now = time[1] * 1000 + time[2] / 1000
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local interval = window / limit
local stored = tonumber(redis.call('GET', KEYS[1]) or now)
local arrival = math.max(stored, now) + interval
local allowed_from = arrival - window
if allowed_from > now then
  return {0, math.ceil(allowed_from - now)}
end
redis.call('SET', KEYS[1], string.format('%.3f', arrival), 'PX', math.ceil(arrival - now))
return {1, math.floor((now - allowed_from) / interval)}
`;

export class RedisRateLimiter implements RateLimiter {
  readonly #redis: Redis;
  readonly #fallback = new MemoryRateLimiter();
  readonly #logger: Logger;

  constructor(redis: Redis, logger: Logger) {
    this.#redis = redis;
    this.#logger = logger;
  }

  async consume(key: string, rate: RateLimit): Promise<RateLimitResult> {
    let reply: unknown;
    try {
      reply = await this.#redis.eval(GCRA_SCRIPT, 1, `hookline:rate:${key}`, rate.limit, rate.windowMs);
    } catch (error) {
      // A cache outage must not take the event API down. Limit per instance until Redis is back.
      this.#logger.warn({ err: error }, 'redis rate limiter unavailable, limiting in memory');
      return this.#fallback.consume(key, rate);
    }
    if (!Array.isArray(reply)) throw new Error('Unexpected reply from the rate limit script');
    const [allowed, value] = reply.map(Number);
    return allowed === 1
      ? { allowed: true, remaining: value ?? 0 }
      : { allowed: false, retryAfterMs: value ?? rate.windowMs };
  }

  async close(): Promise<void> {
    await this.#redis.quit().catch(() => this.#redis.disconnect());
  }
}
