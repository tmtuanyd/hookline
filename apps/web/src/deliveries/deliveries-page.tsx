import { DELIVERY_STATUSES, type Delivery, type DeliveryFilter } from '@hookline/core';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { queries } from '../api/queries.ts';
import { useLiveState, useLiveStore } from '../live/live-provider.tsx';
import { Button } from '../ui/button.tsx';
import form from '../ui/form.module.css';
import { STATUS_NAMES } from '../ui/format.ts';
import { StateMessage } from '../ui/state-message.tsx';
import { useNow } from '../ui/use-now.ts';
import styles from './deliveries-page.module.css';
import { DeliveryList } from './delivery-list.tsx';
import { useReplay } from './use-replay.ts';

const EMPTY: ReadonlySet<string> = new Set();
/** The API takes this many ids in one request. */
const MAX_SELECTED = 100;

/** All deliveries, or only the dead ones with the tools to send them again. Filters live in the address. */
export function DeliveriesPage({ view }: { view: 'all' | 'dead' }): ReactNode {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const filter = useMemo<DeliveryFilter>(() => {
    const status = view === 'dead' ? 'dead' : DELIVERY_STATUSES.find((name) => name === params.get('status'));
    const endpointId = params.get('endpoint');
    const eventType = params.get('type');
    return {
      ...(status === undefined ? {} : { status }),
      ...(endpointId === null ? {} : { endpointId }),
      ...(eventType === null ? {} : { eventType }),
    };
  }, [params, view]);

  const options = queries.deliveries(filter);
  const list = useInfiniteQuery(options);
  const { data: endpoints = [] } = useQuery(queries.endpoints);
  const { data: workspace } = useQuery(queries.workspace);
  const deliveries = useMemo(() => list.data?.pages.flatMap((page) => page.deliveries) ?? [], [list.data]);
  const [selected, setSelected] = useState(EMPTY);
  const replay = useReplay();
  const now = useNow(1_000, useLiveStore().now);
  const hasNewer = useHasNewer(deliveries, filter, list.isSuccess);

  const setFilter = (name: string, value: string): void => {
    setSelected(EMPTY);
    setParams(
      (current) => {
        if (value === '') current.delete(name);
        else current.set(name, value);
        return current;
      },
      { replace: true },
    );
  };

  const showNewest = (): void => {
    // Only the first page: refetching every page that was scrolled through would take longer and help nobody.
    client.setQueryData(options.queryKey, (data) =>
      data === undefined ? data : { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
    );
    void list.refetch();
    window.scrollTo({ top: 0 });
  };

  const eventTypes = [
    ...new Set([
      ...endpoints.flatMap((endpoint) => endpoint.eventTypes),
      ...deliveries.map((d) => d.eventType),
    ]),
  ].toSorted();
  const isFiltered = [...params.keys()].some(
    (key) => key === 'endpoint' || key === 'type' || (key === 'status' && view === 'all'),
  );
  const dead = workspace?.deadLetters ?? 0;
  // Replayed rows stay in place until the list is read again, but they are no longer selectable.
  const stillSelected = deliveries.filter(
    (delivery) => selected.has(delivery.id) && delivery.status === 'dead',
  );

  return (
    <section className={styles.page} aria-label={view === 'dead' ? 'Dead letters' : 'Deliveries'}>
      <header className={styles.head}>
        <div>
          <h1>{view === 'dead' ? 'Dead letters' : 'Deliveries'}</h1>
          {view === 'dead' && (
            <p>
              Hookline gave up on these. Fix the receiver, then send them again with a full set of attempts.
            </p>
          )}
        </div>
        <div className={styles.filters}>
          {view === 'all' && (
            <Filter
              label="Status"
              value={params.get('status') ?? ''}
              onChange={(value) => setFilter('status', value)}
            >
              <option value="">Any status</option>
              {DELIVERY_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {STATUS_NAMES[status]}
                </option>
              ))}
            </Filter>
          )}
          <Filter
            label="Endpoint"
            value={params.get('endpoint') ?? ''}
            onChange={(value) => setFilter('endpoint', value)}
          >
            <option value="">All endpoints</option>
            {endpoints.map((endpoint) => (
              <option key={endpoint.id} value={endpoint.id}>
                {endpoint.name}
              </option>
            ))}
          </Filter>
          <Filter
            label="Event type"
            value={params.get('type') ?? ''}
            onChange={(value) => setFilter('type', value)}
          >
            <option value="">All events</option>
            {eventTypes.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </Filter>
        </div>
      </header>

      {view === 'dead' && deliveries.length > 0 && (
        <div className={styles.actions}>
          <Button
            look={stillSelected.length === 0 ? 'plain' : 'primary'}
            disabled={stillSelected.length === 0}
            isBusy={replay.isPending}
            onClick={() =>
              replay.mutate(
                { ids: stillSelected.map((delivery) => delivery.id) },
                { onSuccess: () => setSelected(EMPTY) },
              )
            }
          >
            {stillSelected.length === 0 ? 'Replay selected' : `Replay ${stillSelected.length} selected`}
          </Button>
          {/* The bulk call knows endpoints but not event types, so it is not offered for a list it would not match. */}
          {filter.eventType === undefined && dead > 0 && (
            <Button
              isBusy={replay.isPending}
              onClick={() =>
                replay.mutate({
                  allDead: true,
                  ...(filter.endpointId === undefined ? {} : { endpointId: filter.endpointId }),
                })
              }
            >
              {filter.endpointId === undefined ? `Replay all ${dead}` : 'Replay all of this endpoint'}
            </Button>
          )}
        </div>
      )}

      {hasNewer && (
        <div className={styles.newer}>
          <button type="button" onClick={showNewest}>
            Show new deliveries
          </button>
        </div>
      )}

      {list.isError && deliveries.length === 0 ? (
        <StateMessage
          title="The deliveries did not load"
          action={<Button onClick={() => void list.refetch()}>Try again</Button>}
        >
          {list.error.message}
        </StateMessage>
      ) : list.isPending ? (
        <Skeleton />
      ) : deliveries.length === 0 ? (
        <Empty view={view} isFiltered={isFiltered} onClear={() => setParams({}, { replace: true })} />
      ) : (
        <DeliveryList
          deliveries={deliveries}
          now={now}
          hasMore={list.hasNextPage}
          isLoadingMore={list.isFetchingNextPage}
          loadError={list.isFetchNextPageError ? list.error.message : null}
          onLoadMore={() => void list.fetchNextPage()}
          selection={
            view === 'all'
              ? null
              : {
                  selected,
                  onToggle: (id) =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (!next.delete(id) && next.size < MAX_SELECTED) next.add(id);
                      return next;
                    }),
                }
          }
        />
      )}
    </section>
  );
}

function Filter({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}): ReactNode {
  return (
    <select
      className={form.select}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {children}
    </select>
  );
}

/** Whether deliveries exist that the list does not show yet. Ids sort by time, so one comparison answers it. */
function useHasNewer(deliveries: readonly Delivery[], filter: DeliveryFilter, isLoaded: boolean): boolean {
  const newest = deliveries[0]?.id ?? '';
  return useLiveState((state) => {
    if (!isLoaded) return false;
    for (const attempt of state.attempts.values()) {
      if (attempt.deliveryId <= newest) continue;
      if (filter.endpointId !== undefined && filter.endpointId !== attempt.endpointId) continue;
      if (filter.eventType !== undefined && filter.eventType !== attempt.eventType) continue;
      if (filter.status !== undefined && filter.status !== attempt.deliveryStatus) continue;
      return true;
    }
    return false;
  });
}

function Empty({
  view,
  isFiltered,
  onClear,
}: {
  view: 'all' | 'dead';
  isFiltered: boolean;
  onClear: () => void;
}): ReactNode {
  if (isFiltered) {
    return (
      <StateMessage title="Nothing matches" action={<Button onClick={onClear}>Clear the filters</Button>}>
        No delivery has this combination of status, endpoint and event.
      </StateMessage>
    );
  }
  return view === 'dead' ? (
    <StateMessage title="No dead letters">
      A delivery lands here after its last attempt fails. Set a receiver on the board to “Always fails” to see
      one in about a minute and a half.
    </StateMessage>
  ) : (
    <StateMessage title="No deliveries yet">
      Send an event, or switch on the simulated traffic on the board.
    </StateMessage>
  );
}

function Skeleton(): ReactNode {
  return (
    <div className={styles.skeleton} role="status" aria-label="Loading deliveries">
      {Array.from({ length: 10 }, (_, index) => (
        <i key={index} />
      ))}
    </div>
  );
}
