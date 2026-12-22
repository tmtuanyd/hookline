import type { LaneAttempt } from '@hookline/core';
import { publishAttempts, publishEndpointChange, type Logger, type MessageBus } from '@hookline/platform';

const FLUSH_MS = 100;

/** Batches live updates, so a busy worker sends a few messages a second instead of one per attempt. */
export class LivePublisher {
  readonly #attempts = new Map<string, LaneAttempt[]>();
  #timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly bus: MessageBus,
    private readonly logger: Logger,
  ) {}

  attempt(workspaceId: string, attempt: LaneAttempt): void {
    const batch = this.#attempts.get(workspaceId);
    if (batch === undefined) this.#attempts.set(workspaceId, [attempt]);
    else batch.push(attempt);
    this.#timer ??= setTimeout(() => void this.flush(), FLUSH_MS);
  }

  endpointChanged(workspaceId: string, endpointId: string): void {
    publishEndpointChange(this.bus, workspaceId, endpointId).catch((error: unknown) => this.#warn(error));
  }

  async flush(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const batches = [...this.#attempts];
    this.#attempts.clear();
    const sent = batches.map(([workspaceId, attempts]) => publishAttempts(this.bus, workspaceId, attempts));
    for (const result of await Promise.allSettled(sent))
      if (result.status === 'rejected') this.#warn(result.reason);
  }

  /** Dashboards catch up from the database, so a failed publish must never fail a delivery. */
  #warn(error: unknown): void {
    this.logger.warn({ err: error }, 'live update not published');
  }
}
