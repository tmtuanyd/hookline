import { DELIVERY_POLICIES, retryCeilingMs } from '@hookline/core';
import type { ReactNode } from 'react';
import styles from './specimen.module.css';

const POLICY = DELIVERY_POLICIES.demo;
const WIDTH = 1120;
const HEIGHT = 330;
const SEA_LEVEL = 262;
const LEFT = 26;
const RIGHT = 90;
/** After these the receiver is back. */
const FAILURES = 4;

/** The waits come from the policy the worker uses, so this drawing cannot disagree with the product. */
const WAITS = Array.from({ length: FAILURES }, (_, index) => retryCeilingMs(index + 1, POLICY.retry));
const ROOTS = WAITS.map((wait) => Math.sqrt(wait));
const TOTAL = ROOTS.reduce((sum, root) => sum + root, 0);
const STOPS = ROOTS.reduce<number[]>(
  (xs, root) => [...xs, (xs.at(-1) ?? 0) + (root / TOTAL) * (WIDTH - LEFT - RIGHT)],
  [LEFT],
);

/** One delivery that fails four times and lands: the signature drawing of the product. */
export function Specimen(): ReactNode {
  return (
    <svg
      className={styles.specimen}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label="A delivery that fails four times. Hookline waits longer after each failure, and the fifth attempt is delivered."
    >
      <line className={styles.level} x1={0} x2={WIDTH} y1={SEA_LEVEL} y2={SEA_LEVEL} />
      {WAITS.map((wait, index) => {
        const [from, to] = [
          (STOPS[index] ?? 0) + 7,
          (STOPS[index + 1] ?? 0) + (index === FAILURES - 1 ? 26 : 7),
        ];
        const top = SEA_LEVEL - 42 - (to - from) * 0.62;
        return (
          <g key={wait} style={{ '--step': index } as React.CSSProperties}>
            <path
              className={styles.hook}
              pathLength={1}
              d={`M${from} ${SEA_LEVEL - 32}C${from} ${top} ${to} ${top} ${to} ${SEA_LEVEL - 32}`}
            />
            <text
              className={styles.wait}
              x={(from + to) / 2}
              y={SEA_LEVEL - 32 - (SEA_LEVEL - 32 - top) * 0.75 - 12}
            >
              {`${wait / 1_000} s`}
            </text>
          </g>
        );
      })}
      {STOPS.map((x, index) => (
        <g key={x} className={styles.stop} style={{ '--step': index } as React.CSSProperties}>
          {index < FAILURES ? (
            <rect className={styles.failed} x={x} y={SEA_LEVEL - 22} width={14} height={44} rx={3} />
          ) : (
            <rect className={styles.landed} x={x} y={SEA_LEVEL - 13} width={52} height={26} rx={13} />
          )}
          <text className={styles.code} x={x + (index < FAILURES ? 7 : 26)} y={SEA_LEVEL + 50}>
            {index < FAILURES ? '503' : '200'}
          </text>
        </g>
      ))}
    </svg>
  );
}
