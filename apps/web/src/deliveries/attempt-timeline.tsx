import type { AttemptSummary } from '@hookline/core';
import { useMemo, type KeyboardEvent, type ReactNode } from 'react';
import { describeOutcome, formatClock, formatDuration } from '../ui/format.ts';
import { useWidth } from '../ui/use-width.ts';
import styles from './attempt-timeline.module.css';
import { layoutTimeline } from './timeline-layout.ts';

const HEIGHT = 104;
const BASE_Y = 66;
const INSET = 22;
const MIN_STEP = 58;

/** Attempts and the waits between them. Each attempt is a tab that opens its request and response. */
export function AttemptTimeline({
  attempts,
  plannedAt,
  selected,
  onSelect,
  panelId,
}: {
  attempts: readonly AttemptSummary[];
  plannedAt: string | null;
  selected: number;
  onSelect: (number: number) => void;
  panelId: string;
}): ReactNode {
  const [ref, available] = useWidth();
  const { stops, waits } = useMemo(() => layoutTimeline(attempts, plannedAt), [attempts, plannedAt]);
  // Many attempts scroll sideways. Few ones do not stretch over the whole sheet.
  const width = Math.min(Math.max(available, stops.length * MIN_STEP), Math.max(stops.length * 150, 200));
  const toPx = (x: number): number => INSET + x * (width - INSET * 2);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = attempts[attempts.findIndex((attempt) => attempt.number === selected) + step];
    if (next === undefined) return;
    onSelect(next.number);
    event.currentTarget.querySelector<HTMLElement>(`[data-number="${next.number}"]`)?.focus();
  };

  return (
    <div ref={ref} className={styles.scroller}>
      <div
        className={styles.timeline}
        role="tablist"
        aria-label="Attempts"
        onKeyDown={onKeyDown}
        style={{ width, height: HEIGHT }}
      >
        <svg className={styles.hooks} width={width} height={HEIGHT} aria-hidden="true">
          {waits.map((wait) => {
            const [from, to] = [toPx(wait.fromX), toPx(wait.toX)];
            return (
              <g key={wait.key} data-planned={wait.isPlanned || undefined}>
                <path d={`M${from} ${BASE_Y - 13}C${from} 18 ${to} 18 ${to} ${BASE_Y - 13}`} />
                <text x={(from + to) / 2} y={18}>
                  {formatDuration(wait.waitMs)}
                </text>
              </g>
            );
          })}
        </svg>
        {stops.map(({ key, x, attempt }) =>
          attempt === null ? (
            <span key={key} className={styles.planned} style={{ left: toPx(x), top: BASE_Y }}>
              <i />
              <small>planned</small>
            </span>
          ) : (
            <button
              key={key}
              type="button"
              role="tab"
              className={styles.stop}
              data-number={attempt.number}
              data-outcome={attempt.outcome}
              aria-selected={attempt.number === selected}
              aria-controls={panelId}
              aria-label={`Attempt ${attempt.number}: ${describeOutcome(attempt)}, at ${formatClock(attempt.startedAt)}`}
              tabIndex={attempt.number === selected ? 0 : -1}
              onClick={() => onSelect(attempt.number)}
              style={{ left: toPx(x), top: BASE_Y }}
            >
              <i />
              <small>{attempt.statusCode ?? SHORT_NAMES[attempt.outcome]}</small>
            </button>
          ),
        )}
      </div>
    </div>
  );
}

const SHORT_NAMES: Record<AttemptSummary['outcome'], string> = {
  in_flight: 'sending',
  succeeded: 'ok',
  http_error: 'error',
  timeout: 'timeout',
  network_error: 'no link',
  blocked: 'blocked',
  lost: 'lost',
};
