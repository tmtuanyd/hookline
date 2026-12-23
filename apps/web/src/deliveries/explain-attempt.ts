import type { AttemptDetail, DeliveryDetail } from '@hookline/core';
import { formatDuration } from '../ui/format.ts';

/** What happened in an attempt and what Hookline did next, in one or two sentences. */
export function explainAttempt(
  attempt: AttemptDetail,
  delivery: Pick<DeliveryDetail, 'attempts' | 'status'>,
): string {
  const took = attempt.durationMs === null ? '' : ` after ${formatDuration(attempt.durationMs)}`;
  const isLast = attempt.number === delivery.attempts.at(-1)?.number;
  const next =
    attempt.retryAt !== null && attempt.durationMs !== null
      ? ` Hookline planned the next try ${formatDuration(Date.parse(attempt.retryAt) - Date.parse(attempt.startedAt) - attempt.durationMs)} later.`
      : isLast && delivery.status === 'dead'
        ? ' No attempts were left, so the delivery became a dead letter.'
        : '';
  switch (attempt.outcome) {
    case 'in_flight':
      return 'The request is on its way. The worker holds a lease on it; if the worker dies, another one takes over when the lease ends.';
    case 'succeeded':
      return `The receiver accepted the event${took}.`;
    case 'http_error':
      return attempt.statusCode !== null && attempt.statusCode >= 300 && attempt.statusCode < 400
        ? `The receiver replied with a redirect. Hookline does not follow redirects, so this counts as a failure.${next}`
        : `The receiver replied ${attempt.statusCode ?? 'with an error'}${took}. Anything but 2xx is a failure.${next}`;
    case 'timeout':
      return `No complete response${took}. The receiver may still have processed the event, which is why it has to recognise repeats.${next}`;
    case 'network_error':
      return `The connection failed${took}: ${attempt.error ?? 'no reason given'}.${next}`;
    case 'blocked':
      return `Hookline refused to send this: ${attempt.error ?? 'the address is not allowed'}.`;
    case 'lost':
      return `The worker stopped before it could store a result. The receiver may have got this request.${next}`;
  }
}
