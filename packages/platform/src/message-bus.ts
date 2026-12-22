import { Redis } from 'ioredis';
import pg from 'pg';
import type { Pool } from './db.js';
import type { Logger } from './logger.js';

/**
 * Fire-and-forget messages between processes:
 *  - `work`: new deliveries are due, so an idle worker need not wait for its next poll;
 *  - `live`: attempts changed, for the dashboards that are watching.
 *
 * Losing a message is allowed. Workers poll anyway, and dashboards catch up from
 * the database, so neither channel needs a durable log.
 */
export type Channel = 'work' | 'live';

export type Subscription = {
  onMessage: (payload: string) => void;
  /** The connection was lost and is back: messages may have been missed. */
  onGap: () => void;
};

export abstract class MessageBus {
  abstract publish(channel: Channel, payload: string): Promise<void>;
  abstract subscribe(channel: Channel, subscription: Subscription): Promise<void>;
  abstract close(): Promise<void>;
}

const topic = (channel: Channel): string => `hookline_${channel}`;

/** Used when no Redis is configured. One extra service fewer, at the price of load on the primary database. */
export class PostgresMessageBus implements MessageBus {
  readonly #pool: Pool;
  readonly #url: string;
  readonly #logger: Logger;
  readonly #subscriptions = new Map<Channel, Subscription[]>();
  #listener: pg.Client | null = null;
  #closed = false;

  constructor(options: { pool: Pool; url: string; logger: Logger }) {
    this.#pool = options.pool;
    this.#url = options.url;
    this.#logger = options.logger;
  }

  async publish(channel: Channel, payload: string): Promise<void> {
    await this.#pool.query('select pg_notify($1, $2)', [topic(channel), payload]);
  }

  async subscribe(channel: Channel, subscription: Subscription): Promise<void> {
    const existing = this.#subscriptions.get(channel);
    if (existing !== undefined) {
      existing.push(subscription);
      return;
    }
    this.#subscriptions.set(channel, [subscription]);
    if (this.#listener === null) await this.#connect();
    else await this.#listener.query(`listen ${topic(channel)}`);
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#listener?.end().catch(() => {});
  }

  /** LISTEN belongs to a connection, so it needs one of its own outside the pool. */
  async #connect(): Promise<void> {
    const client = new pg.Client({ connectionString: this.#url, application_name: 'hookline-listen' });
    client.on('notification', (message) => {
      for (const [channel, subscriptions] of this.#subscriptions) {
        if (message.channel !== topic(channel)) continue;
        for (const subscription of subscriptions) subscription.onMessage(message.payload ?? '');
      }
    });
    let lost = false;
    const onLost = (): void => {
      if (lost || this.#closed) return;
      lost = true;
      this.#listener = null;
      this.#logger.warn('postgres listener disconnected');
      void this.#reconnect();
    };
    client.on('error', onLost);
    client.on('end', onLost);
    await client.connect();
    for (const channel of this.#subscriptions.keys()) await client.query(`listen ${topic(channel)}`);
    this.#listener = client;
  }

  async #reconnect(): Promise<void> {
    for (let delayMs = 200; !this.#closed; delayMs = Math.min(delayMs * 2, 5_000)) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        await this.#connect();
      } catch {
        continue;
      }
      this.#logger.info('postgres listener reconnected');
      for (const subscription of [...this.#subscriptions.values()].flat()) subscription.onGap();
      return;
    }
  }
}

export class RedisMessageBus implements MessageBus {
  readonly #publisher: Redis;
  readonly #subscriber: Redis;
  readonly #subscriptions = new Map<Channel, Subscription[]>();
  #wasReady = false;

  constructor(options: { url: string; logger: Logger }) {
    this.#publisher = createRedis(options.url, options.logger);
    // A connection in subscribe mode cannot run other commands.
    this.#subscriber = createRedis(options.url, options.logger, { waitForConnection: true });
    this.#subscriber.on('message', (name: string, payload: string) => {
      for (const [channel, subscriptions] of this.#subscriptions) {
        if (name !== topic(channel)) continue;
        for (const subscription of subscriptions) subscription.onMessage(payload);
      }
    });
    this.#subscriber.on('ready', () => {
      if (this.#wasReady)
        for (const subscription of [...this.#subscriptions.values()].flat()) subscription.onGap();
      this.#wasReady = true;
    });
  }

  async publish(channel: Channel, payload: string): Promise<void> {
    await this.#publisher.publish(topic(channel), payload);
  }

  async subscribe(channel: Channel, subscription: Subscription): Promise<void> {
    const existing = this.#subscriptions.get(channel);
    if (existing !== undefined) {
      existing.push(subscription);
      return;
    }
    this.#subscriptions.set(channel, [subscription]);
    // ioredis subscribes again by itself after a reconnect.
    await this.#subscriber.subscribe(topic(channel));
  }

  close(): Promise<void> {
    this.#publisher.disconnect();
    this.#subscriber.disconnect();
    return Promise.resolve();
  }
}

export function createRedis(
  url: string,
  logger: Logger,
  options: { waitForConnection?: boolean } = {},
): Redis {
  const redis = new Redis(url, {
    // Commands fail at once while disconnected, because their callers have a
    // fallback. A subscription waits instead.
    enableOfflineQueue: options.waitForConnection ?? false,
    maxRetriesPerRequest: options.waitForConnection === true ? null : 1,
    connectTimeout: 5_000,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });
  redis.on('error', (error: Error) => logger.warn({ err: error }, 'redis connection error'));
  return redis;
}
