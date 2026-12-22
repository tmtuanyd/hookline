import type { DeliveryPolicy } from './retry.js';

/**
 * Per-endpoint circuit breaker.
 *
 *   closed ──threshold failures──▶ open ──cool-down passed, one probe claimed──▶ half_open
 *     ▲                             ▲                                              │
 *     └────────────success──────────┼──────────────────────────────────────────────┤
 *                                   └───────────failure, longer cool-down──────────┘
 *
 * While it is open the queue does not claim work for the endpoint, so waiting
 * deliveries keep their remaining attempts instead of burning them on a
 * receiver that is known to be down.
 */
export type Breaker =
  | { state: 'closed'; consecutiveFailures: number }
  | { state: 'open'; openUntil: Date; openCount: number }
  | { state: 'half_open'; openCount: number };

export type AttemptVerdict = 'success' | 'failure';

export const CLOSED_BREAKER: Breaker = { state: 'closed', consecutiveFailures: 0 };

export function cooldownMs(openCount: number, config: DeliveryPolicy['breaker']): number {
  return Math.min(config.cooldownMs * config.cooldownFactor ** (openCount - 1), config.maxCooldownMs);
}

export function recordAttempt(
  breaker: Breaker,
  verdict: AttemptVerdict,
  now: Date,
  config: DeliveryPolicy['breaker'],
): Breaker {
  switch (breaker.state) {
    case 'closed': {
      if (verdict === 'success') return CLOSED_BREAKER;
      const consecutiveFailures = breaker.consecutiveFailures + 1;
      if (consecutiveFailures < config.failureThreshold) return { state: 'closed', consecutiveFailures };
      return open(1, now, config);
    }
    case 'open':
      // A request that started before the breaker opened. Only a probe may decide.
      return breaker;
    case 'half_open':
      return verdict === 'success' ? CLOSED_BREAKER : open(breaker.openCount + 1, now, config);
    default:
      return unreachable(breaker);
  }
}

/** How many more deliveries may start for this endpoint right now. */
export function availableSlots(options: {
  breaker: Breaker;
  inFlight: number;
  maxInFlight: number;
  now: Date;
}): number {
  const { breaker, inFlight, maxInFlight, now } = options;
  const probeSlots = inFlight === 0 ? 1 : 0;
  switch (breaker.state) {
    case 'closed':
      return Math.max(0, maxInFlight - inFlight);
    case 'open':
      return now >= breaker.openUntil ? probeSlots : 0;
    case 'half_open':
      return probeSlots;
    default:
      return unreachable(breaker);
  }
}

/** The breaker after work was claimed: claiming from an open breaker is what makes it a probe. */
export function onClaimed(breaker: Breaker): Breaker {
  return breaker.state === 'open' ? { state: 'half_open', openCount: breaker.openCount } : breaker;
}

function open(openCount: number, now: Date, config: DeliveryPolicy['breaker']): Breaker {
  return { state: 'open', openCount, openUntil: new Date(now.getTime() + cooldownMs(openCount, config)) };
}

function unreachable(value: never): never {
  throw new Error(`Unhandled breaker state: ${JSON.stringify(value)}`);
}
