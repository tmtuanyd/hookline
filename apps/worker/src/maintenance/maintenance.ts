import {
  expireOldDeliveries,
  ingestEvent,
  InjectLogger,
  inTransaction,
  Pool,
  publishEndpointChange,
  MessageBus,
  reapExpiredLeases,
  rows,
  sampleEvent,
  WorkSignal,
  type Logger,
} from '@hookline/platform';
import { SIMULATED_EVENT_LIMIT, type Plan } from '@hookline/core';
import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { DeliveryWorker } from '../delivery/delivery-worker.js';

const SECOND = 1_000;

/**
 * Periodic work. Every worker runs all of it: each task takes its rows with
 * SKIP LOCKED or is harmless to repeat, so no leader election is needed.
 */
@Injectable()
export class Maintenance implements OnApplicationBootstrap, OnModuleDestroy {
  readonly #timers = new Set<NodeJS.Timeout>();
  readonly #active = new Set<Promise<void>>();
  #isStopping = false;

  constructor(
    private readonly pool: Pool,
    private readonly bus: MessageBus,
    private readonly workSignal: WorkSignal,
    private readonly worker: DeliveryWorker,
    @InjectLogger() private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    this.#every(5 * SECOND, 'heartbeat', () => this.#heartbeat());
    this.#every(SECOND, 'reap expired leases', () => this.#reap());
    this.#every(SECOND / 2, 'simulated traffic', () => this.#sendSimulatedTraffic());
    this.#every(
      30 * SECOND,
      'expire old deliveries',
      async () => void (await expireOldDeliveries(this.pool)),
    );
    this.#every(30 * SECOND, 'delete expired workspaces', () => this.#deleteExpiredWorkspaces());
  }

  /** First step of a shutdown, before the delivery worker drains. */
  async onModuleDestroy(): Promise<void> {
    this.#isStopping = true;
    for (const timer of this.#timers) clearTimeout(timer);
    await Promise.allSettled(this.#active);
    await this.pool.query('delete from workers where id = $1', [this.worker.id]);
  }

  /** Runs now and then again after each pause, so a slow run never overlaps itself. */
  #every(intervalMs: number, name: string, task: () => Promise<void>): void {
    const run = (): void => {
      const active = task()
        .catch((error: unknown) => this.logger.error({ err: error, task: name }, 'maintenance task failed'))
        .finally(() => {
          this.#active.delete(active);
          if (this.#isStopping) return;
          const timer = setTimeout(() => {
            this.#timers.delete(timer);
            run();
          }, intervalMs);
          this.#timers.add(timer);
        });
      this.#active.add(active);
    };
    run();
  }

  async #heartbeat(): Promise<void> {
    await this.pool.query(
      `insert into workers (id, in_flight) values ($1, $2)
       on conflict (id) do update set last_seen_at = now(), in_flight = excluded.in_flight`,
      [this.worker.id, this.worker.inFlight],
    );
    await this.pool.query("delete from workers where last_seen_at < now() - interval '1 minute'");
  }

  async #reap(): Promise<void> {
    const released = await reapExpiredLeases(this.pool);
    if (released.length === 0) return;
    this.logger.warn(
      { deliveryIds: released.map((delivery) => delivery.deliveryId) },
      'recovered from a lost worker',
    );
    this.workSignal.send();
    const endpoints = new Map(released.map((delivery) => [delivery.endpointId, delivery.workspaceId]));
    for (const [endpointId, workspaceId] of endpoints)
      await publishEndpointChange(this.bus, workspaceId, endpointId);
  }

  /** Sends the next sample event for each demo workspace that somebody is looking at. */
  async #sendSimulatedTraffic(): Promise<void> {
    const due = await inTransaction(this.pool, async (db) => {
      const workspaces = await rows<{ id: string; plan: Plan }>(
        db,
        `select id, plan from workspaces
         where traffic_enabled and traffic_next_at <= now() and traffic_sent < $1
           and last_seen_at > now() - interval '30 seconds'
         order by traffic_next_at limit 50
         for no key update skip locked`,
        [SIMULATED_EVENT_LIMIT],
      );
      await db.query(
        `update workspaces
         set traffic_sent = traffic_sent + 1, traffic_next_at = now() + (0.5 + random() * 2) * interval '1 second'
         where id = any($1)`,
        [workspaces.map((workspace) => workspace.id)],
      );
      return workspaces;
    });
    for (const workspace of due) {
      const event = sampleEvent(Math.random);
      await ingestEvent(this.pool, {
        workspaceId: workspace.id,
        plan: workspace.plan,
        ...event,
        idempotencyKey: null,
        simulated: true,
      });
    }
    if (due.length > 0) this.workSignal.send();
  }

  async #deleteExpiredWorkspaces(): Promise<void> {
    // A few at a time: the cascade touches every event, delivery and attempt.
    const deleted = await this.pool.query(
      'delete from workspaces where id in (select id from workspaces where expires_at < now() limit 5 for update skip locked)',
    );
    if ((deleted.rowCount ?? 0) > 0)
      this.logger.info({ count: deleted.rowCount }, 'expired workspaces deleted');
  }
}
