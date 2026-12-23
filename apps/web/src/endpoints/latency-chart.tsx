import type { Bucket, Overview } from '@hookline/core';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { formatDuration, formatShortClock } from '../ui/format.ts';
import { useWidth } from '../ui/use-width.ts';
import styles from './latency-chart.module.css';

const HEIGHT = 200;
const TOP = 12;
const BOTTOM = 24;
const RIGHT = 44;
const SERIES = ['p99', 'p95', 'p50'] as const;
type Series = (typeof SERIES)[number];
type Point = { slot: number; bucket: Bucket };

/** Three percentiles as lines on one axis. Gaps stay gaps: no request means no response time. */
export function LatencyChart({
  overview,
  endpointId,
}: {
  overview: Overview | undefined;
  endpointId: string;
}): ReactNode {
  const [ref, width] = useWidth();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  if (overview === undefined)
    return (
      <div ref={ref} className={styles.chart} style={{ height: HEIGHT }} role="status" aria-label="Loading" />
    );

  const fromMs = Date.parse(overview.from);
  const slots = Math.round((Date.parse(overview.to) - fromMs) / overview.bucketMs);
  const points: Point[] = (overview.lanes.find((lane) => lane.endpointId === endpointId)?.buckets ?? [])
    .filter((bucket) => bucket.p50 !== null)
    .map((bucket) => ({ slot: Math.round((Date.parse(bucket.at) - fromMs) / overview.bucketMs), bucket }));
  if (points.length === 0) return <p className={styles.empty}>No requests in the last hour.</p>;

  const max = niceMax(Math.max(...points.map(({ bucket }) => bucket.p99 ?? 0)));
  const toX = (slot: number): number => ((slot + 0.5) / slots) * (width - RIGHT);
  const toY = (ms: number): number => TOP + (1 - ms / max) * (HEIGHT - TOP - BOTTOM);
  const active = activeIndex === null ? undefined : points[activeIndex];
  const last = points.at(-1);

  const onKeyDown = (event: KeyboardEvent): void => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    setActiveIndex((current) => Math.min(Math.max((current ?? points.length) + step, 0), points.length - 1));
  };

  return (
    <figure>
      <div
        ref={ref}
        className={styles.chart}
        style={{ height: HEIGHT }}
        role="group"
        tabIndex={0}
        aria-label="Response times. Use the arrow keys to read them"
        onKeyDown={onKeyDown}
        onBlur={() => setActiveIndex(null)}
        onPointerLeave={() => setActiveIndex(null)}
        onPointerMove={(event) => {
          const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
          let nearest = 0;
          for (const [index, point] of points.entries()) {
            if (Math.abs(toX(point.slot) - x) < Math.abs(toX(points[nearest]?.slot ?? 0) - x))
              nearest = index;
          }
          setActiveIndex(nearest);
        }}
      >
        <svg width={width} height={HEIGHT} aria-hidden="true">
          {[0, 0.5, 1].map((share) => (
            <g key={share} className={styles.grid}>
              <line x1={0} x2={width - RIGHT} y1={toY(max * share)} y2={toY(max * share)} />
              <text x={width} y={toY(max * share) + 4}>
                {formatDuration(max * share)}
              </text>
            </g>
          ))}
          {active !== undefined && (
            <line
              className={styles.cursor}
              x1={toX(active.slot)}
              x2={toX(active.slot)}
              y1={TOP}
              y2={HEIGHT - BOTTOM}
            />
          )}
          {SERIES.map((series) => (
            <g key={series} data-series={series} className={styles.series}>
              <path d={linePath(points, series, toX, toY)} />
              {/* A request with empty minutes around it would otherwise draw nothing. */}
              {points
                .filter((point, index) => isAlone(points, index) || point === active)
                .map((point) => (
                  <circle
                    key={point.slot}
                    cx={toX(point.slot)}
                    cy={toY(point.bucket[series] ?? 0)}
                    r={point === active ? 4 : 2.5}
                  />
                ))}
            </g>
          ))}
          <text className={styles.time} x={0} y={HEIGHT - 4}>
            {formatShortClock(overview.from)}
          </text>
          <text className={styles.time} x={width - RIGHT} y={HEIGHT - 4} textAnchor="end">
            {formatShortClock(overview.to)}
          </text>
        </svg>
      </div>
      <figcaption className={styles.key} role="status">
        {SERIES.toReversed().map((series) => {
          const value = (active ?? last)?.bucket[series];
          return (
            <span key={series} data-series={series}>
              {series} <b>{value == null ? '–' : formatDuration(value)}</b>
            </span>
          );
        })}
        <small>{active === undefined ? 'most recent' : `at ${formatShortClock(active.bucket.at)}`}</small>
      </figcaption>
    </figure>
  );
}

function linePath(
  points: Point[],
  series: Series,
  toX: (slot: number) => number,
  toY: (ms: number) => number,
): string {
  return points
    .map((point, index) => {
      const isJoined = points[index - 1]?.slot === point.slot - 1;
      return `${isJoined ? 'L' : 'M'}${toX(point.slot).toFixed(1)} ${toY(point.bucket[series] ?? 0).toFixed(1)}`;
    })
    .join('');
}

function isAlone(points: Point[], index: number): boolean {
  const slot = points[index]?.slot ?? 0;
  return points[index - 1]?.slot !== slot - 1 && points[index + 1]?.slot !== slot + 1;
}

/** The next 1, 2 or 5 times a power of ten, so the axis has round numbers and seldom changes. */
function niceMax(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  return ([1, 2, 5, 10].find((factor) => factor * power >= value) ?? 10) * power;
}
