import type { AttemptVerdict } from './breaker.js';

export const ATTEMPT_OUTCOMES = [
  'in_flight',
  'succeeded',
  'http_error',
  'timeout',
  'network_error',
  'blocked',
  'lost',
] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

/** What one HTTP attempt produced. `in_flight` and `lost` are queue states, not results. */
export type AttemptResult =
  | { outcome: 'succeeded' | 'http_error'; statusCode: number; retryAfterMs: number | null }
  | { outcome: 'timeout' | 'network_error' | 'blocked'; error: string };

export type DeadReason = 'exhausted' | 'blocked' | 'endpoint_gone' | 'expired';

export type NextStep =
  | { step: 'done' }
  | { step: 'retry'; retryAfterMs: number | null }
  | { step: 'dead'; reason: DeadReason; disableEndpoint: boolean };

/** Decides what happens to a delivery after an attempt. Any non-2xx is a failure, redirects included. */
export function nextStep(result: AttemptResult, attemptsLeft: number): NextStep {
  if (result.outcome === 'succeeded') return { step: 'done' };
  // The address broke our own rules; asking again would not change them.
  if (result.outcome === 'blocked') return { step: 'dead', reason: 'blocked', disableEndpoint: false };
  if (result.outcome === 'http_error' && result.statusCode === 410) {
    return { step: 'dead', reason: 'endpoint_gone', disableEndpoint: true };
  }
  if (attemptsLeft <= 0) return { step: 'dead', reason: 'exhausted', disableEndpoint: false };
  return { step: 'retry', retryAfterMs: result.outcome === 'http_error' ? result.retryAfterMs : null };
}

export function verdictOf(result: AttemptResult): AttemptVerdict {
  return result.outcome === 'succeeded' ? 'success' : 'failure';
}
