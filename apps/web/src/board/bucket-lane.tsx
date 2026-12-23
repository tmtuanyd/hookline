import type { Bucket, Overview } from '@hookline/core';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { formatDuration, formatShortClock, plural } from '../ui/format.ts';
import { LANE_HEIGHT } from './live-lane.tsx';
import styles from './board.module.css';

const PLOT_HEIGHT = LANE_HEIGHT - 14;

/** Stored history of one endpoint, summed into time buckets. */
export function BucketLane({
  name,
  overview,
  buckets,
  width,
}: {
  name: string;
  overview: Pick<Overview, 'from' | 'to' | 'bucketMs'>;
  buckets: readonly Bucket[];
  width: number;
}): ReactNode {
  const [activeSlot, setActiveSlot] = useState<number | null>(null);
  const fromMs = Date.parse(overview.from);
  const slotCount = Math.round((Date.parse(overview.to) - fromMs) / overview.bucketMs);
  const slotWidth = width / slotCount;
  const max = Math.max(5, ...buckets.map((bucket) => bucket.succeeded + bucket.failed));
  const unit = PLOT_HEIGHT / max;
  const bySlot = new Map(
    buckets.map((bucket) => [Math.round((Date.parse(bucket.at) - fromMs) / overview.bucketMs), bucket]),
  );

  const onKeyDown = (event: KeyboardEvent): void => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    setActiveSlot((current) => Math.min(Math.max((current ?? slotCount) + step, 0), slotCount - 1));
  };

  return (
    <div
      className={styles.lane}
      style={{ height: LANE_HEIGHT }}
      role="group"
      tabIndex={0}
      aria-label={`History of ${name}. Use the arrow keys to read it`}
      onPointerMove={(event) => {
        const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
        setActiveSlot(Math.min(Math.max(Math.floor(x / slotWidth), 0), slotCount - 1));
      }}
      onPointerLeave={() => setActiveSlot(null)}
      onBlur={() => setActiveSlot(null)}
      onKeyDown={onKeyDown}
    >
      {activeSlot !== null && (
        <div className={styles.crosshair} style={{ left: activeSlot * slotWidth, width: slotWidth }} />
      )}
      <svg className={styles.canvas} aria-hidden="true">
        {[...bySlot].map(([slot, bucket]) => {
          const okHeight = bucket.succeeded * unit;
          const failedHeight = bucket.failed * unit;
          const barWidth = Math.max(Math.min(slotWidth - 2, 24), 0);
          const x = slot * slotWidth + (slotWidth - barWidth) / 2;
          const gap = okHeight > 0 && failedHeight > 0 ? 2 : 0;
          return (
            <g key={bucket.at} className={styles.bar}>
              <rect
                data-kind="ok"
                x={x}
                width={barWidth}
                y={LANE_HEIGHT - okHeight}
                height={okHeight}
                rx={1.5}
              />
              <rect
                data-kind="failed"
                x={x}
                width={barWidth}
                y={LANE_HEIGHT - okHeight - failedHeight}
                height={Math.max(failedHeight - gap, 0)}
                rx={1.5}
              />
            </g>
          );
        })}
      </svg>
      {activeSlot !== null && (
        <BucketTooltip
          bucket={bySlot.get(activeSlot)}
          at={new Date(fromMs + activeSlot * overview.bucketMs).toISOString()}
          x={(activeSlot + 0.5) * slotWidth}
          isRightHalf={activeSlot > slotCount / 2}
        />
      )}
    </div>
  );
}

function BucketTooltip({
  bucket,
  at,
  x,
  isRightHalf,
}: {
  bucket: Bucket | undefined;
  at: string;
  x: number;
  isRightHalf: boolean;
}): ReactNode {
  return (
    <div
      className={styles.tooltip}
      data-side={isRightHalf ? 'left' : 'right'}
      style={{ left: x, top: 40 }}
      role="status"
    >
      {bucket === undefined ? (
        <strong>No attempts</strong>
      ) : (
        <>
          <strong>{plural(bucket.succeeded, 'delivered', 'delivered')}</strong>
          <span>{bucket.failed} failed</span>
          {bucket.p95 !== null && <span>95% within {formatDuration(bucket.p95)}</span>}
        </>
      )}
      <span className="numeric">from {formatShortClock(at)}</span>
    </div>
  );
}
