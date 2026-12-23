import type { Delivery } from '@hookline/core';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '../ui/button.tsx';
import { DeliveryRow } from './delivery-row.tsx';
import styles from './delivery-list.module.css';

const LOAD_AHEAD_ROWS = 15;

type Selection = { selected: ReadonlySet<string>; onToggle: (id: string) => void };

/** Renders only the rows in view and asks for the next page shortly before the end. */
export function DeliveryList({
  deliveries,
  now,
  hasMore,
  isLoadingMore,
  loadError,
  onLoadMore,
  selection,
}: {
  deliveries: readonly Delivery[];
  now: number;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadError: string | null;
  onLoadMore: () => void;
  selection: Selection | null;
}): ReactNode {
  const listRef = useRef<HTMLUListElement>(null);
  const [offsetTop, setOffsetTop] = useState(0);
  useLayoutEffect(() => {
    // The list starts below the header, which the scroll position of the window includes.
    if (listRef.current !== null) setOffsetTop(listRef.current.getBoundingClientRect().top + window.scrollY);
  }, []);
  const rowHeight = useIsNarrow() ? 64 : 48;

  const virtualizer = useWindowVirtualizer({
    count: deliveries.length,
    estimateSize: () => rowHeight,
    overscan: 8,
    scrollMargin: offsetTop,
    getItemKey: (index) => deliveries[index]?.id ?? index,
  });
  useEffect(() => virtualizer.measure(), [virtualizer, rowHeight]);

  const rows = virtualizer.getVirtualItems();
  const isNearEnd = (rows.at(-1)?.index ?? 0) >= deliveries.length - LOAD_AHEAD_ROWS;
  useEffect(() => {
    if (isNearEnd && hasMore && !isLoadingMore && loadError === null) onLoadMore();
  }, [isNearEnd, hasMore, isLoadingMore, loadError, onLoadMore]);

  return (
    <>
      <ul ref={listRef} className={styles.list} style={{ height: virtualizer.getTotalSize() }}>
        {rows.map((row) => {
          const delivery = deliveries[row.index];
          if (delivery === undefined) return null;
          return (
            <li
              key={row.key}
              className={styles.item}
              data-selectable={selection !== null || undefined}
              aria-setsize={hasMore ? -1 : deliveries.length}
              aria-posinset={row.index + 1}
              style={{ height: row.size, transform: `translateY(${row.start - offsetTop}px)` }}
            >
              {selection !== null && (
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    aria-label={`Select ${delivery.eventType} for ${delivery.endpointName}`}
                    checked={selection.selected.has(delivery.id) && delivery.status === 'dead'}
                    disabled={delivery.status !== 'dead'}
                    onChange={() => selection.onToggle(delivery.id)}
                  />
                </label>
              )}
              <DeliveryRow delivery={delivery} now={now} />
            </li>
          );
        })}
      </ul>
      <p className={styles.end} role="status">
        {loadError !== null ? (
          <>
            {loadError} <Button onClick={onLoadMore}>Try again</Button>
          </>
        ) : isLoadingMore ? (
          'Loading older deliveries'
        ) : hasMore ? null : (
          'That is everything'
        )}
      </p>
    </>
  );
}

const NARROW = '(max-width: 860px)';

/** The same breakpoint as the row's stylesheet, because the virtualizer has to know the height. */
function useIsNarrow(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(NARROW);
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    },
    () => window.matchMedia(NARROW).matches,
  );
}
