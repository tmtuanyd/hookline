import type { Delivery } from '@hookline/core';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatClock, formatDuration } from '../ui/format.ts';
import { AttemptLine } from './attempt-line.tsx';
import { describeStatus } from './describe-status.ts';
import styles from './delivery-row.module.css';

export function DeliveryRow({ delivery, now }: { delivery: Delivery; now: number }): ReactNode {
  const [params] = useSearchParams();
  const search = new URLSearchParams(params);
  search.set('delivery', delivery.id);
  search.delete('attempt');
  const ageMs = now - Date.parse(delivery.createdAt);
  return (
    <Link className={styles.row} to={{ search: search.toString() }} preventScrollReset>
      <AttemptLine delivery={delivery} />
      <span className={styles.event}>{delivery.eventType}</span>
      <span className={styles.endpoint}>{delivery.endpointName}</span>
      <span className={styles.status} data-status={delivery.status}>
        {describeStatus(delivery, now)}
      </span>
      <time className={styles.time} dateTime={delivery.createdAt} title={formatClock(delivery.createdAt)}>
        {ageMs < 2_000 ? 'now' : `${formatDuration(Math.floor(ageMs / 1_000) * 1_000)} ago`}
      </time>
    </Link>
  );
}
