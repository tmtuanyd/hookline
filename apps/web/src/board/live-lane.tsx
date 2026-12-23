import type { Endpoint, LaneAttempt } from '@hookline/core';
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { describeOutcome, formatClock, formatDuration } from '../ui/format.ts';
import { buildLane, hookPath, type Hook, type Mark } from './lane-model.ts';
import styles from './board.module.css';
import { toX, useDrift, type TimeScale } from './use-drift.ts';

export const LANE_HEIGHT = 84;
const FIRST_ROW_Y = 44;
const ROW_STEP = 14;
const HOOK_HEIGHT = 36;
/** Marks are small, so anything this close to the pointer counts as hit. */
const HIT_RADIUS = 18;

const rowY = (row: number): number => FIRST_ROW_Y + row * ROW_STEP;

export type LiveTiming = { scale: TimeScale; now: () => number; pausedAt: number | null };

/** The attempts of one endpoint, drifting left with time. Planned retries wait to the right of "now". */
export function LiveLane({
  endpoint,
  attempts,
  timing,
  onOpen,
}: {
  endpoint: Endpoint;
  attempts: readonly LaneAttempt[];
  timing: LiveTiming;
  onOpen: (deliveryId: string) => void;
}): ReactNode {
  const { scale, now, pausedAt } = timing;
  const openUntil = endpoint.breaker.state === 'open' ? Date.parse(endpoint.breaker.openUntil) : null;
  const { marks, hooks } = useMemo(() => buildLane(attempts, openUntil), [attempts, openUntil]);
  const layerRef = useDrift(scale, now, pausedAt);
  const flightRef = useDrift(scale, now, pausedAt);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const listId = useId();
  const active = marks.find((mark) => mark.key === activeKey);

  const findNearest = (event: PointerEvent<HTMLDivElement>): Mark | undefined => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const timeMs = pausedAt ?? now();
    const left = (time: number): number => scale.nowX + (time - timeMs) * scale.pxPerMs;
    let nearest: { mark: Mark; distance: number } | undefined;
    for (const mark of marks) {
      const dx = Math.max(left(mark.startMs) - x, x - left(mark.endMs ?? timeMs) - 8, 0);
      const distance = Math.hypot(dx, rowY(mark.row) - y);
      if (distance < HIT_RADIUS && (nearest === undefined || distance < nearest.distance))
        nearest = { mark, distance };
    }
    return nearest?.mark;
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const index = marks.findIndex((mark) => mark.key === activeKey);
    const moves: Record<string, number> = {
      ArrowLeft: index < 0 ? marks.length - 1 : index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: marks.length - 1,
    };
    const target = moves[event.key];
    if (target !== undefined) {
      event.preventDefault();
      setActiveKey(marks[Math.min(Math.max(target, 0), marks.length - 1)]?.key ?? null);
    } else if (event.key === 'Enter' && active !== undefined) onOpen(active.attempt.deliveryId);
    else if (event.key === 'Escape') setActiveKey(null);
  };

  const heldFrom = marks.at(-1)?.endMs ?? null;

  return (
    <div
      className={styles.lane}
      style={{ height: LANE_HEIGHT }}
      role="listbox"
      tabIndex={0}
      aria-label={`Attempts for ${endpoint.name}. Use the arrow keys to move between them and Enter to open one`}
      aria-activedescendant={active === undefined ? undefined : `${listId}-${active.key}`}
      data-has-target={active !== undefined || undefined}
      onPointerMove={(event) => setActiveKey(findNearest(event)?.key ?? null)}
      onPointerLeave={() => setActiveKey(null)}
      onBlur={() => setActiveKey(null)}
      onClick={(event) => {
        const mark = findNearest(event as unknown as PointerEvent<HTMLDivElement>);
        if (mark !== undefined) onOpen(mark.attempt.deliveryId);
      }}
      onKeyDown={onKeyDown}
    >
      {/* Requests in progress end at the "now" line because this window ends there. */}
      <div className={styles.flightWindow} style={{ width: scale.nowX }}>
        <div ref={flightRef} className={styles.layer}>
          <svg className={styles.canvas}>
            {marks.map((mark) =>
              mark.endMs === null ? (
                <rect
                  key={mark.key}
                  className={styles.flight}
                  x={toX(mark.startMs, scale)}
                  y={rowY(mark.row) - 4}
                  width={60_000 * scale.pxPerMs}
                  height={8}
                  rx={4}
                />
              ) : null,
            )}
          </svg>
        </div>
      </div>
      <div ref={layerRef} className={styles.layer}>
        {openUntil !== null && heldFrom !== null && openUntil > heldFrom && (
          <div
            className={styles.held}
            style={{ left: toX(heldFrom, scale) + 6, width: (openUntil - heldFrom) * scale.pxPerMs - 6 }}
          />
        )}
        <svg className={styles.canvas}>
          {hooks.map((hook) => (
            <HookMark
              key={hook.key}
              hook={hook}
              scale={scale}
              isActive={active?.attempt.deliveryId === hook.key.split(':')[0]}
            />
          ))}
          {marks.map((mark) => (
            <AttemptMark
              key={mark.key}
              id={`${listId}-${mark.key}`}
              mark={mark}
              scale={scale}
              isActive={mark === active}
            />
          ))}
        </svg>
        {active !== undefined && (
          <div
            className={styles.tooltip}
            style={{ left: toX(active.startMs, scale), top: rowY(active.row) - 12 }}
          >
            <strong>{describeOutcome({ ...active.attempt, outcome: active.outcome })}</strong>
            <span>
              {active.attempt.eventType}, attempt {active.attempt.number}
            </span>
            <span className="numeric">
              {formatClock(active.attempt.startedAt)}
              {active.attempt.durationMs !== null && `, took ${formatDuration(active.attempt.durationMs)}`}
            </span>
            {active.attempt.retryAt !== null && active.endMs !== null && (
              <span>Next try after {formatDuration(Date.parse(active.attempt.retryAt) - active.endMs)}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function AttemptMark({
  id,
  mark,
  scale,
  isActive,
}: {
  id: string;
  mark: Mark;
  scale: TimeScale;
  isActive: boolean;
}): ReactNode {
  const x = toX(mark.startMs, scale);
  const label = `${describeOutcome({ ...mark.attempt, outcome: mark.outcome })}, ${mark.attempt.eventType}, attempt ${mark.attempt.number}`;
  const isSuccess = mark.outcome === 'succeeded';
  // Different shapes, not only colours: delivered is a low pill, failed a tall block.
  const height = isSuccess ? 9 : 16;
  const width = Math.max(((mark.endMs ?? mark.startMs) - mark.startMs) * scale.pxPerMs, isSuccess ? 9 : 6);
  return (
    <rect
      id={id}
      role="option"
      aria-selected={isActive}
      aria-label={label}
      className={styles.mark}
      data-outcome={mark.outcome}
      data-active={isActive || undefined}
      x={x}
      y={rowY(mark.row) - height / 2}
      width={mark.endMs === null ? 0 : width}
      height={height}
      rx={isSuccess ? 4.5 : 1.5}
    />
  );
}

function HookMark({ hook, scale, isActive }: { hook: Hook; scale: TimeScale; isActive: boolean }): ReactNode {
  const toHookX = toX(hook.toMs, scale);
  const y = rowY(hook.row);
  return (
    <g
      className={styles.hook}
      data-scheduled={hook.isScheduled || undefined}
      data-active={isActive || undefined}
    >
      <path
        d={hookPath(toX(hook.fromMs, scale) + 2, toHookX + 2, y - 5, HOOK_HEIGHT)}
        pathLength={hook.isScheduled ? undefined : 1}
      />
      {hook.isScheduled && <circle cx={toHookX + 2} cy={y} r={4} />}
    </g>
  );
}
