import type { LaneAttempt } from '@hookline/core';
import { useMemo, type ReactNode } from 'react';
import { tally } from './lane-model.ts';
import { LANE_HEIGHT, type LiveTiming } from './live-lane.tsx';
import styles from './board.module.css';
import { toX, useDrift } from './use-drift.ts';

const SLOT_MS = 2_000;
const PLOT_HEIGHT = LANE_HEIGHT - 14;

/** Attempts per two seconds over all endpoints. Failures sit on top, so the blue part reads from one baseline. */
export function ThroughputStrip({
  attempts,
  timing,
}: {
  attempts: readonly LaneAttempt[];
  timing: LiveTiming;
}): ReactNode {
  const { scale, now, pausedAt } = timing;
  const layerRef = useDrift(scale, now, pausedAt);
  const slots = useMemo(() => tally(attempts, SLOT_MS), [attempts]);
  // Steps of five keep the scale still while traffic changes a little.
  const max = Math.max(
    5,
    Math.ceil(Math.max(0, ...slots.map((slot) => slot.succeeded + slot.failed)) / 5) * 5,
  );
  const unit = PLOT_HEIGHT / max;
  const width = Math.max(SLOT_MS * scale.pxPerMs - 2, 1);

  return (
    <div className={styles.lane} style={{ height: LANE_HEIGHT }} aria-hidden="true">
      <div className={styles.flightWindow} style={{ width: scale.nowX }}>
        <div ref={layerRef} className={styles.layer}>
          <svg className={styles.canvas}>
            {slots.map((slot) => {
              const x = toX(slot.atMs, scale);
              const okHeight = slot.succeeded * unit;
              const failedHeight = slot.failed * unit;
              const gap = okHeight > 0 && failedHeight > 0 ? 2 : 0;
              return (
                <g key={slot.atMs} className={styles.bar}>
                  <rect
                    data-kind="ok"
                    x={x}
                    width={width}
                    y={LANE_HEIGHT - okHeight}
                    height={okHeight}
                    rx={1.5}
                  />
                  <rect
                    data-kind="failed"
                    x={x}
                    width={width}
                    y={LANE_HEIGHT - okHeight - failedHeight}
                    height={Math.max(failedHeight - gap, 0)}
                    rx={1.5}
                  />
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
