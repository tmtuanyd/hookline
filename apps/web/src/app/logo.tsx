import type { ReactNode } from 'react';

/** A failed attempt, the hook, and the delivery it lands on. */
export function Logo(): ReactNode {
  return (
    <svg width="28" height="22" viewBox="0 0 28 22" aria-hidden="true">
      <path
        d="M4.5 13C4.5 1 21 1 21 12.500"
        fill="none"
        stroke="var(--magenta)"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <rect x="1.500" y="12" width="6" height="9" rx="1.2" fill="var(--flare)" />
      <rect x="14.500" y="13.500" width="13" height="7" rx="3.500" fill="var(--sea)" />
    </svg>
  );
}
