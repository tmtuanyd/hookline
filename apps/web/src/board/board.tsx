import {
  OVERVIEW_WINDOWS,
  type Endpoint,
  type LaneAttempt,
  type OverviewWindow,
  type Stats,
  type Workspace,
} from '@hookline/core';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { queries } from '../api/queries.ts';
import { useOpenDelivery } from '../deliveries/use-open-delivery.ts';
import { EndpointCondition } from '../endpoints/endpoint-condition.tsx';
import { ReceiverSelect } from '../endpoints/receiver-select.tsx';
import { useLiveState, useLiveStore } from '../live/live-provider.tsx';
import { formatDuration, formatPercent, formatShortClock } from '../ui/format.ts';
import { useNow } from '../ui/use-now.ts';
import { useWidth } from '../ui/use-width.ts';
import styles from './board.module.css';
import { BoardControls } from './board-controls.tsx';
import { BucketLane } from './bucket-lane.tsx';
import { computeStats } from './lane-model.ts';
import { LiveLane, type LiveTiming } from './live-lane.tsx';
import { ThroughputStrip } from './throughput-strip.tsx';
import type { TimeScale } from './use-drift.ts';

const LIVE_STATS_MS = 120_000;
/** The share of the plot left of "now". The rest shows planned retries. */
const PAST_SHARE = 0.8;

type BoardWindow = 'live' | OverviewWindow;

export function Board({ endpoints, workspace }: { endpoints: Endpoint[]; workspace: Workspace }): ReactNode {
  const [params, setParams] = useSearchParams();
  const requested = OVERVIEW_WINDOWS.find((window) => window === params.get('window'));
  const window: BoardWindow = requested ?? 'live';
  const [plotRef, plotWidth] = useWidth();
  const [paused, setPaused] = useState<{ at: number; attempts: LaneAttempt[] } | null>(null);
  const store = useLiveStore();

  const selectWindow = (next: BoardWindow): void =>
    setParams(
      (current) => {
        if (next === 'live') current.delete('window');
        else current.set('window', next);
        return current;
      },
      { replace: true, preventScrollReset: true },
    );

  return (
    <section className={styles.board} aria-label="Delivery attempts">
      <BoardControls
        window={window}
        onWindow={selectWindow}
        isPaused={paused !== null}
        onPause={() =>
          setPaused((current) =>
            current === null ? { at: store.now(), attempts: [...store.getState().attempts.values()] } : null,
          )
        }
        workspace={workspace}
      />
      <div className={styles.grid} role="group">
        <div className={styles.head}>
          <span />
          {/* Every plot has the width of this cell. */}
          <div ref={plotRef} className={styles.ruler}>
            {window === 'live' ? <LiveRuler width={plotWidth} /> : <HistoryRuler window={window} />}
          </div>
          <abbr title="Share of attempts that got a 2xx answer">Success</abbr>
          <abbr title="Half of all attempts were at least this fast">p50</abbr>
          <abbr title="95% of attempts were at least this fast">p95</abbr>
          <abbr title="99% of attempts were at least this fast">p99</abbr>
        </div>
        {window === 'live' ? (
          <LiveRows endpoints={endpoints} width={plotWidth} paused={paused} />
        ) : (
          <HistoryRows endpoints={endpoints} width={plotWidth} window={window} />
        )}
      </div>
      <Legend isLive={window === 'live'} />
    </section>
  );
}

function pastMs(width: number): number {
  return width < 560 ? 60_000 : 120_000;
}

function LiveRows({
  endpoints,
  width,
  paused,
}: {
  endpoints: Endpoint[];
  width: number;
  paused: { at: number; attempts: LaneAttempt[] } | null;
}): ReactNode {
  const store = useLiveStore();
  const liveAttempts = useLiveState((state) => state.attempts);
  const attempts = useMemo(() => paused?.attempts ?? [...liveAttempts.values()], [paused, liveAttempts]);
  const byEndpoint = useMemo(() => Map.groupBy(attempts, (attempt) => attempt.endpointId), [attempts]);
  // Numbers also change when attempts leave the window, so they follow the clock as well.
  const tick = useNow(2_000, store.now);
  const sinceMs = (paused?.at ?? tick) - LIVE_STATS_MS;

  const [anchorMs] = useState(() => store.now());
  const scale = useMemo<TimeScale>(
    () => ({ anchorMs, nowX: Math.round(width * PAST_SHARE), pxPerMs: (width * PAST_SHARE) / pastMs(width) }),
    [anchorMs, width],
  );
  const timing: LiveTiming = { scale, now: store.now, pausedAt: paused?.at ?? null };
  const openDelivery = useOpenDelivery();
  const total = computeStats(attempts, sinceMs);

  return (
    <>
      <Row
        label={
          <TotalLabel detail={`${Math.round(total.attempts / (LIVE_STATS_MS / 60_000))} attempts a minute`} />
        }
        stats={total}
        isTotal
      >
        <ThroughputStrip attempts={attempts} timing={timing} />
      </Row>
      {endpoints.map((endpoint) => (
        <Row
          key={endpoint.id}
          label={<EndpointLabel endpoint={endpoint} />}
          stats={computeStats(byEndpoint.get(endpoint.id) ?? [], sinceMs)}
          isDisabled={!endpoint.enabled}
        >
          <LiveLane
            endpoint={endpoint}
            attempts={byEndpoint.get(endpoint.id) ?? NO_ATTEMPTS}
            timing={timing}
            onOpen={openDelivery}
          />
        </Row>
      ))}
    </>
  );
}

const NO_ATTEMPTS: LaneAttempt[] = [];
const NO_STATS: Stats = { attempts: 0, succeeded: 0, p50: null, p95: null, p99: null };

function HistoryRows({
  endpoints,
  width,
  window,
}: {
  endpoints: Endpoint[];
  width: number;
  window: OverviewWindow;
}): ReactNode {
  const { data, error, isPlaceholderData } = useQuery(queries.overview(window));
  if (data === undefined) {
    return <p className={styles.notice}>{error === null ? 'Reading the history' : error.message}</p>;
  }
  const lanes = new Map(data.lanes.map((lane) => [lane.endpointId, lane]));
  const minutes = (Date.parse(data.to) - Date.parse(data.from)) / 60_000;
  return (
    <div className={styles.rows} data-stale={isPlaceholderData || undefined}>
      <Row
        label={<TotalLabel detail={`${Math.round(data.total.stats.attempts / minutes)} attempts a minute`} />}
        stats={data.total.stats}
        isTotal
      >
        <BucketLane name="all endpoints" overview={data} buckets={data.total.buckets} width={width} />
      </Row>
      {endpoints.map((endpoint) => (
        <Row
          key={endpoint.id}
          label={<EndpointLabel endpoint={endpoint} />}
          stats={lanes.get(endpoint.id)?.stats ?? NO_STATS}
          isDisabled={!endpoint.enabled}
        >
          <BucketLane
            name={endpoint.name}
            overview={data}
            buckets={lanes.get(endpoint.id)?.buckets ?? []}
            width={width}
          />
        </Row>
      ))}
    </div>
  );
}

function Row({
  label,
  stats,
  children,
  isTotal = false,
  isDisabled = false,
}: {
  label: ReactNode;
  stats: Stats;
  children: ReactNode;
  isTotal?: boolean;
  isDisabled?: boolean;
}): ReactNode {
  const isWorrying = stats.attempts > 0 && stats.succeeded / stats.attempts < 0.9;
  return (
    <div className={styles.row} data-total={isTotal || undefined} data-disabled={isDisabled || undefined}>
      <div className={styles.label}>{label}</div>
      <div className={styles.plot}>{children}</div>
      <dl className={styles.stats}>
        <div data-worrying={isWorrying || undefined}>
          <dt>Success</dt>
          <dd>{formatPercent(stats.succeeded, stats.attempts)}</dd>
        </div>
        {(['p50', 'p95', 'p99'] as const).map((name) => {
          const value = stats[name];
          return (
            <div key={name} data-name={name}>
              <dt>{name}</dt>
              <dd>{value === null ? '–' : formatDuration(value)}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function TotalLabel({ detail }: { detail: string }): ReactNode {
  return (
    <>
      <strong>All endpoints</strong>
      <span className={`${styles.detail} numeric`}>{detail}</span>
    </>
  );
}

function EndpointLabel({ endpoint }: { endpoint: Endpoint }): ReactNode {
  return (
    <>
      <Link to={`/app/endpoints/${endpoint.id}`} className={styles.name}>
        {endpoint.name}
      </Link>
      <span className={styles.detail}>
        <EndpointCondition endpoint={endpoint} />
      </span>
      {endpoint.receiver !== null && <ReceiverSelect endpoint={endpoint} look="inline" />}
    </>
  );
}

function LiveRuler({ width }: { width: number }): ReactNode {
  const past = pastMs(width);
  const nowX = Math.round(width * PAST_SHARE);
  const marks = [past, past / 2].map((ms) => ({ ms, x: nowX - (ms / past) * nowX }));
  return (
    <>
      {marks.map(({ ms, x }) => (
        <span key={ms} style={{ left: x }} data-edge={x === 0 || undefined}>
          {ms / 60_000 >= 1 ? `${ms / 60_000} min ago` : `${ms / 1_000} s ago`}
        </span>
      ))}
      <strong style={{ left: nowX }}>now</strong>
      <span data-end="">next {Math.round(((width - nowX) / nowX) * (past / 1_000)) || 0} s</span>
    </>
  );
}

function HistoryRuler({ window }: { window: OverviewWindow }): ReactNode {
  const { data } = useQuery(queries.overview(window));
  if (data === undefined) return null;
  const from = Date.parse(data.from);
  const middle = new Date((from + Date.parse(data.to)) / 2).toISOString();
  return (
    <>
      <span data-edge="" style={{ left: 0 }}>
        {formatShortClock(data.from)}
      </span>
      <span style={{ left: '50%' }}>{formatShortClock(middle)}</span>
      <span data-end="">{formatShortClock(data.to)}</span>
    </>
  );
}

function Legend({ isLive }: { isLive: boolean }): ReactNode {
  return (
    <ul className={styles.legend} aria-label="Legend">
      <li>
        <svg width="16" height="16" aria-hidden="true">
          <rect className={styles.mark} data-outcome="succeeded" x="1" y="4" width="14" height="8" rx="4" />
        </svg>
        Delivered
      </li>
      <li>
        <svg width="8" height="16" aria-hidden="true">
          <rect
            className={styles.mark}
            data-outcome="http_error"
            x="1"
            y="1"
            width="6"
            height="14"
            rx="1.500"
          />
        </svg>
        Failed
      </li>
      {isLive && (
        <>
          <li>
            <svg width="30" height="16" aria-hidden="true" className={styles.hook}>
              <path d="M2 14C2 0 28 0 28 14" />
            </svg>
            Waited, then tried again
          </li>
          <li>
            <svg width="32" height="16" aria-hidden="true" className={styles.hook} data-scheduled="">
              <path d="M2 12C2 0 26 0 26 8" />
              <circle cx="26" cy="11.500" r="3.500" />
            </svg>
            Next try is planned
          </li>
          <li>
            <i className={styles.heldKey} />
            Paused by the circuit breaker
          </li>
        </>
      )}
    </ul>
  );
}
