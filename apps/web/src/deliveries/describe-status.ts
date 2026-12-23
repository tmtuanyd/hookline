import type { Delivery } from '@hookline/core';
import { formatDuration, STATUS_NAMES } from '../ui/format.ts';

export const DEAD_REASONS: Record<NonNullable<Delivery['deadReason']>, string> = {
  exhausted: 'no attempts left',
  blocked: 'address not allowed',
  endpoint_gone: 'receiver replied 410 Gone',
  expired: 'too old to deliver',
};

/** The state of a delivery in a few words, with the one detail that matters in that state. */
export function describeStatus(
  delivery: Pick<Delivery, 'status' | 'deadReason' | 'nextAttemptAt' | 'createdAt' | 'finishedAt'>,
  now: number,
): string {
  switch (delivery.status) {
    case 'succeeded':
    case 'delivering':
      return STATUS_NAMES[delivery.status];
    case 'dead':
      return delivery.deadReason === null ? 'Dead' : `Dead, ${DEAD_REASONS[delivery.deadReason]}`;
    case 'pending': {
      const inMs = delivery.nextAttemptAt === null ? 0 : Date.parse(delivery.nextAttemptAt) - now;
      // Overdue is normal behind a paused endpoint, so it is not shown as an error.
      return inMs > 0 ? `Next try in ${formatDuration(Math.ceil(inMs / 1_000) * 1_000)}` : 'In the queue';
    }
  }
}
