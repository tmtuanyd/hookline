import type { Delivery } from '@hookline/core';
import type { ReactNode } from 'react';
import { describeOutcome, plural, STATUS_NAMES } from '../ui/format.ts';
import styles from './attempt-line.module.css';

const STEP = 19;
const BASE_Y = 19;
const SHOWN = 7;

/** The story of a delivery in one glyph: a mark for each attempt, and a hook for each time it tried again. */
export function AttemptLine({ delivery }: { delivery: Pick<Delivery, 'attempts' | 'status'> }): ReactNode {
  const hidden = Math.max(0, delivery.attempts.length - SHOWN);
  const attempts = delivery.attempts.slice(hidden);
  const isWaiting = delivery.status === 'pending';
  const last = attempts.at(-1);
  const count = attempts.length + (isWaiting ? 1 : 0);
  const summary = `${STATUS_NAMES[delivery.status]} after ${plural(delivery.attempts.length, 'attempt')}${last === undefined ? '' : `. Last: ${describeOutcome(last)}`}`;

  return (
    <span className={styles.line}>
      {hidden > 0 && <span className={styles.more}>+{hidden}</span>}
      <svg width={count * STEP + 4} height={28} role="img" aria-label={summary}>
        {Array.from({ length: count - 1 }, (_, index) => {
          const x = index * STEP + 9;
          const isPlanned = isWaiting && index === count - 2;
          return (
            <path
              key={index}
              className={styles.hook}
              data-planned={isPlanned || undefined}
              d={`M${x} ${BASE_Y - 7}C${x} ${BASE_Y - 20} ${x + STEP} ${BASE_Y - 20} ${x + STEP} ${BASE_Y - 7}`}
            />
          );
        })}
        {attempts.map((attempt, index) =>
          attempt.outcome === 'succeeded' ? (
            <rect
              key={attempt.number}
              className={styles.ok}
              x={index * STEP + 3}
              y={BASE_Y - 4}
              width={12}
              height={8}
              rx={4}
            />
          ) : (
            <rect
              key={attempt.number}
              className={attempt.outcome === 'in_flight' ? styles.flight : styles.failed}
              data-outcome={attempt.outcome}
              x={index * STEP + 6}
              y={BASE_Y - 6}
              width={6}
              height={12}
              rx={1.5}
            />
          ),
        )}
        {isWaiting && <circle className={styles.planned} cx={(count - 1) * STEP + 9} cy={BASE_Y} r={3.5} />}
      </svg>
    </span>
  );
}
