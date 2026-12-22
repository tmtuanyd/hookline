import { randomUUID } from 'node:crypto';
import type {
  AttemptOutcome,
  AttemptTrigger,
  DeliveryStatus,
  LaneAttempt,
  LiveMessage,
} from '@hookline/core';
import {
  InjectLogger,
  liveNoticeSchema,
  MessageBus,
  Pool,
  rows,
  type LiveNotice,
  type Logger,
} from '@hookline/platform';
import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Observable, type Subscriber } from 'rxjs';
import type { WorkspaceScope } from '../auth/caller.js';
import { ApiException } from '../http/api-exception.js';

/** `id` is the time to resume from, in milliseconds. */
export type LiveEvent = { id: string; data: LiveMessage };

const HEARTBEAT_MS = 10_000;
const MAX_STREAMS_PER_WORKSPACE = 10;
/** A client that was away longer than this fetches everything again. */
const MAX_GAP_MS = 5 * 60_000;
const MAX_GAP_ATTEMPTS = 500;
/** Covers clock differences between servers and results that were committed a moment after they were timed. */
const OVERLAP_MS = 10_000;
/** The longest an attempt can run. Older rows cannot have changed inside the gap, which lets the query use the time index. */
const LONGEST_ATTEMPT_MS = 30_000;

/**
 * Pushes changes to the dashboards connected to this API instance.
 *
 * The bus may lose messages and that is fine: every reconnect, whether of a
 * browser or of the bus, is followed by a catch-up from the database. The
 * catch-up overlaps what was already sent, and clients merge by delivery and
 * attempt number. It is the same bargain this product offers its customers:
 * at least once, with a receiver that can tell repeats apart.
 */
@Injectable()
export class LiveService implements OnApplicationBootstrap, OnModuleDestroy {
  readonly #streams = new Map<string, Map<string, Subscriber<LiveEvent>>>();
  #heartbeat: NodeJS.Timeout | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly bus: MessageBus,
    @InjectLogger() private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    this.bus
      .subscribe('live', {
        onMessage: (payload) => this.#forward(payload),
        onGap: () => this.#broadcast({ kind: 'reset' }),
      })
      .catch((error: unknown) => this.logger.error({ err: error }, 'live updates unavailable'));
    this.#heartbeat = setInterval(() => void this.#beat(), HEARTBEAT_MS);
  }

  /** Ends the streams first. Otherwise they would keep the HTTP server open until the shutdown is forced. */
  onModuleDestroy(): void {
    if (this.#heartbeat !== null) clearInterval(this.#heartbeat);
    for (const streams of this.#streams.values())
      for (const subscriber of streams.values()) subscriber.complete();
  }

  open(scope: WorkspaceScope, resumeFromMs: number | null): Observable<LiveEvent> {
    const { workspaceId } = scope;
    if ((this.#streams.get(workspaceId)?.size ?? 0) >= MAX_STREAMS_PER_WORKSPACE) {
      throw new ApiException(
        'rate_limited',
        'Too many live connections for this workspace. Close another tab',
      );
    }
    return new Observable((subscriber) => {
      const streamId = randomUUID();
      const streams = this.#streams.get(workspaceId) ?? new Map<string, Subscriber<LiveEvent>>();
      // Listening starts before the catch-up reads, so nothing can fall between the two.
      this.#streams.set(workspaceId, streams.set(streamId, subscriber));
      this.#send(subscriber, { kind: 'time', serverTime: new Date().toISOString() });
      void this.#markSeen([workspaceId]);
      if (resumeFromMs !== null) {
        this.#catchUp(workspaceId, resumeFromMs).then(
          (messages) => messages.forEach((message) => this.#send(subscriber, message)),
          (error: unknown) => {
            this.logger.error({ err: error, workspaceId }, 'live catch-up failed');
            this.#send(subscriber, { kind: 'reset' });
          },
        );
      }
      return () => {
        streams.delete(streamId);
        if (streams.size === 0) this.#streams.delete(workspaceId);
      };
    });
  }

  /** The attempts of the last minutes, for the first paint and after a reset. */
  recentAttempts(scope: WorkspaceScope, sinceMs: number): Promise<LaneAttempt[]> {
    return this.#attemptsSince(scope.workspaceId, new Date(sinceMs), new Date(0), 2_000);
  }

  async #catchUp(workspaceId: string, resumeFromMs: number): Promise<LiveMessage[]> {
    const gapMs = Date.now() - resumeFromMs;
    if (gapMs > MAX_GAP_MS) return [{ kind: 'reset' }];
    const changedSince = new Date(resumeFromMs - OVERLAP_MS);
    const attempts = await this.#attemptsSince(
      workspaceId,
      new Date(changedSince.getTime() - LONGEST_ATTEMPT_MS),
      changedSince,
      MAX_GAP_ATTEMPTS + 1,
    );
    return attempts.length > MAX_GAP_ATTEMPTS ? [{ kind: 'reset' }] : [{ kind: 'attempts', attempts }];
  }

  async #attemptsSince(
    workspaceId: string,
    startedSince: Date,
    changedSince: Date,
    limit: number,
  ): Promise<LaneAttempt[]> {
    const found = await rows<{
      delivery_id: string;
      endpoint_id: string;
      event_type: string;
      delivery_status: DeliveryStatus;
      number: number;
      trigger: AttemptTrigger;
      outcome: AttemptOutcome;
      status_code: number | null;
      started_at: Date;
      duration_ms: number | null;
      retry_at: Date | null;
    }>(
      this.pool,
      `select a.delivery_id, a.endpoint_id, ev.type as event_type, d.status as delivery_status, a.number, a.trigger,
              a.outcome, a.status_code, a.started_at, a.duration_ms, a.retry_at
       from attempts a
       join deliveries d on d.id = a.delivery_id
       join events ev on ev.id = d.event_id
       where a.workspace_id = $1 and a.started_at >= $2
         and (a.outcome = 'in_flight' or a.started_at + coalesce(a.duration_ms, 0) * interval '1 millisecond' >= $3)
       order by a.started_at desc
       limit $4`,
      [workspaceId, startedSince, changedSince, limit],
    );
    return found.reverse().map((row) => ({
      deliveryId: row.delivery_id,
      endpointId: row.endpoint_id,
      eventType: row.event_type,
      deliveryStatus: row.delivery_status,
      number: row.number,
      trigger: row.trigger,
      outcome: row.outcome,
      statusCode: row.status_code,
      startedAt: row.started_at.toISOString(),
      durationMs: row.duration_ms,
      retryAt: row.retry_at?.toISOString() ?? null,
    }));
  }

  #forward(payload: string): void {
    let notice: LiveNotice;
    try {
      notice = liveNoticeSchema.parse(JSON.parse(payload));
    } catch (error) {
      this.logger.warn({ err: error }, 'live notice ignored');
      return;
    }
    const streams = this.#streams.get(notice.workspaceId);
    if (streams === undefined) return;
    for (const subscriber of streams.values()) {
      if (notice.attempts.length > 0) this.#send(subscriber, { kind: 'attempts', attempts: notice.attempts });
      if (notice.changedEndpointId !== null) {
        this.#send(subscriber, { kind: 'endpoint', endpointId: notice.changedEndpointId });
      }
    }
  }

  #broadcast(message: LiveMessage): void {
    for (const streams of this.#streams.values())
      for (const stream of streams.values()) this.#send(stream, message);
  }

  #send(subscriber: Subscriber<LiveEvent>, data: LiveMessage): void {
    subscriber.next({ id: String(Date.now()), data });
  }

  async #beat(): Promise<void> {
    this.#broadcast({ kind: 'time', serverTime: new Date().toISOString() });
    await this.#markSeen([...this.#streams.keys()]);
  }

  /** Keeps live publishing and simulated traffic going for workspaces that somebody is looking at. */
  async #markSeen(workspaceIds: string[]): Promise<void> {
    if (workspaceIds.length === 0) return;
    await this.pool
      .query('update workspaces set last_seen_at = now() where id = any($1)', [workspaceIds])
      .catch((error: unknown) => this.logger.warn({ err: error }, 'last seen time not updated'));
  }
}
