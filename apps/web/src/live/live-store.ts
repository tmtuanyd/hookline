import type { LaneAttempt } from '@hookline/core';
import { mergeAttempts, pruneAttempts, type AttemptMap } from './attempts.ts';
import type { LiveStatus } from './connection.ts';

export type LiveState = { attempts: AttemptMap; status: LiveStatus };

/** Longer than the board shows, so an arc does not lose its start at the edge. */
const KEEP_MS = 180_000;
const CLOCK_TOLERANCE_MS = 400;

/**
 * Recent attempts, outside React: they change several times a second, and only
 * the board and a few readouts need to know. Read it with `useLiveState`.
 */
export class LiveStore {
  #state: LiveState = { attempts: new Map(), status: 'connecting' };
  #clockOffsetMs = 0;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly getState = (): LiveState => this.#state;

  /** The server's clock. The board uses it, so a wrong local clock cannot shift the marks. */
  readonly now = (): number => Date.now() + this.#clockOffsetMs;

  setStatus(status: LiveStatus): void {
    if (status !== this.#state.status) this.#set({ ...this.#state, status });
  }

  syncClock(serverTime: string): void {
    const offset = Date.parse(serverTime) - Date.now();
    // Small differences are network delay. Following them would make the board jitter.
    if (Math.abs(offset - this.#clockOffsetMs) > CLOCK_TOLERANCE_MS) this.#clockOffsetMs = offset;
  }

  replace(attempts: readonly LaneAttempt[]): void {
    this.#set({ ...this.#state, attempts: mergeAttempts(new Map(), attempts) });
  }

  merge(incoming: readonly LaneAttempt[]): void {
    const attempts = pruneAttempts(mergeAttempts(this.#state.attempts, incoming), this.now() - KEEP_MS);
    if (attempts !== this.#state.attempts) this.#set({ ...this.#state, attempts });
  }

  #set(state: LiveState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }
}
