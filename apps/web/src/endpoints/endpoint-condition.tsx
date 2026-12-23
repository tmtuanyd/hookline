import type { Endpoint } from '@hookline/core';
import type { ReactNode } from 'react';
import { useLiveStore } from '../live/live-provider.tsx';
import { plural } from '../ui/format.ts';
import { useNow } from '../ui/use-now.ts';
import styles from './endpoint-condition.module.css';

/** One short line on what the endpoint is doing. The most important fact wins. */
export function EndpointCondition({ endpoint }: { endpoint: Endpoint }): ReactNode {
  const store = useLiveStore();
  const now = useNow(1_000, store.now);
  const waiting = endpoint.waiting > 0 ? `, ${endpoint.waiting} waiting` : '';
  const { breaker } = endpoint;
  if (!endpoint.enabled) {
    return endpoint.disabledReason === 'gone'
      ? 'Off: the receiver replied 410 Gone'
      : `Switched off${waiting}`;
  }
  if (breaker.state === 'half_open')
    return <span className={styles.paused}>{`Testing with one request${waiting}`}</span>;
  if (breaker.state === 'open') {
    const inMs = Date.parse(breaker.openUntil) - now;
    return (
      <span className={styles.paused}>
        {inMs > 0 ? `Paused, test in ${Math.ceil(inMs / 1_000)} s` : 'Paused, about to test'}
        {waiting}
      </span>
    );
  }
  return endpoint.waiting > 0
    ? plural(endpoint.waiting, 'delivery waiting', 'deliveries waiting')
    : 'Receiving';
}
