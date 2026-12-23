import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';

const RUN_MS = 10 * 60_000;

/** How time maps to pixels on the live board. `anchorMs` is the time drawn at x = 0 inside a drifting layer. */
export type TimeScale = { anchorMs: number; pxPerMs: number; nowX: number };

export const toX = (timeMs: number, scale: TimeScale): number => (timeMs - scale.anchorMs) * scale.pxPerMs;

/**
 * Moves a layer to the left at the speed of time.
 *
 * It is one long linear animation, which the browser runs on the compositor.
 * No JavaScript runs per frame, and nothing is painted again until the content
 * of the layer changes.
 */
export function useDrift(
  scale: TimeScale,
  now: () => number,
  pausedAt: number | null,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const { anchorMs, pxPerMs, nowX } = scale;
  const isStepped = usePrefersReducedMotion();

  useEffect(() => {
    const layer = ref.current;
    if (layer === null || pxPerMs === 0) return;
    const at = (timeMs: number): string => `translate3d(${nowX - (timeMs - anchorMs) * pxPerMs}px, 0, 0)`;
    if (pausedAt !== null) {
      layer.style.transform = at(pausedAt);
      return () => {
        layer.style.transform = '';
      };
    }
    let animation: Animation;
    const run = (): void => {
      const from = now();
      animation = layer.animate([{ transform: at(from) }, { transform: at(from + RUN_MS) }], {
        duration: RUN_MS,
        fill: 'forwards',
        // Without motion the board still has to keep time: it moves in one step every two seconds.
        easing: isStepped ? `steps(${RUN_MS / 2_000})` : 'linear',
      });
      animation.onfinish = run;
    };
    run();
    return () => {
      animation.onfinish = null;
      animation.cancel();
    };
  }, [anchorMs, pxPerMs, nowX, now, pausedAt, isStepped]);

  return ref;
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(REDUCED_MOTION);
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    },
    () => window.matchMedia(REDUCED_MOTION).matches,
  );
}
