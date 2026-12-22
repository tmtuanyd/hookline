import {
  createLogger,
  createRedis,
  MemoryRateLimiter,
  PostgresMessageBus,
  RedisMessageBus,
  RedisRateLimiter,
  type MessageBus,
  type RateLimiter,
} from '@hookline/platform';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { testPool, waitFor } from './support/fixtures.ts';

/**
 * One contract, run against every implementation. The Redis half needs
 * TEST_REDIS_URL; CI sets it, and locally those tests are skipped without it.
 */
const redisUrl = process.env['TEST_REDIS_URL'];
const logger = createLogger('test', 'silent');
const pool = testPool();
afterAll(() => pool.end());

const buses: {
  name: string;
  create: () => MessageBus;
  breakConnections: () => Promise<unknown>;
  skip: boolean;
}[] = [
  {
    name: 'Postgres',
    skip: false,
    create: () => new PostgresMessageBus({ pool, url: inject('databaseUrl'), logger }),
    breakConnections: () =>
      pool.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'hookline-listen'",
      ),
  },
  {
    name: 'Redis',
    skip: redisUrl === undefined,
    create: () => new RedisMessageBus({ url: redisUrl ?? '', logger }),
    breakConnections: async () => {
      const redis = createRedis(redisUrl ?? '', logger, { waitForConnection: true });
      await redis.call('CLIENT', 'KILL', 'TYPE', 'pubsub');
      await redis.quit();
    },
  },
];

describe.each(buses)('$name message bus', ({ create, breakConnections, skip }) => {
  it.skipIf(skip)('delivers to every subscriber of a channel and to no other', async () => {
    const [sender, first, second] = [create(), create(), create()];
    const received: string[] = [];
    await first.subscribe('live', {
      onMessage: (payload) => received.push(`first ${payload}`),
      onGap: () => {},
    });
    await second.subscribe('live', {
      onMessage: (payload) => received.push(`second ${payload}`),
      onGap: () => {},
    });
    await second.subscribe('work', { onMessage: () => received.push('work'), onGap: () => {} });
    await waitFor('the message', async () => {
      await sender.publish('live', 'hello').catch(() => {});
      return received.length >= 2;
    });
    expect(new Set(received)).toEqual(new Set(['first hello', 'second hello']));
    await Promise.all([sender.close(), first.close(), second.close()]);
  });

  it.skipIf(skip)('reports a gap after a lost connection and then goes on', async () => {
    const [sender, listener] = [create(), create()];
    let gaps = 0;
    const received: string[] = [];
    await listener.subscribe('live', {
      onMessage: (payload) => received.push(payload),
      onGap: () => (gaps += 1),
    });
    await breakConnections();
    await waitFor('the gap', () => gaps === 1);
    await waitFor('messages after the gap', async () => {
      await sender.publish('live', 'after').catch(() => {});
      return received.includes('after');
    });
    await Promise.all([sender.close(), listener.close()]);
  });
});

const limiters: { name: string; skip: boolean; create: () => RateLimiter }[] = [
  { name: 'memory', skip: false, create: () => new MemoryRateLimiter() },
  {
    name: 'Redis',
    skip: redisUrl === undefined,
    create: () =>
      new RedisRateLimiter(createRedis(redisUrl ?? '', logger, { waitForConnection: true }), logger),
  },
];

describe.each(limiters)('$name rate limiter', ({ create, skip }) => {
  const rate = { limit: 10, windowMs: 2_000 };

  it.skipIf(skip)('allows exactly the limit in a burst, separately for each key', async () => {
    const limiter = create();
    const key = `burst-${Math.random()}`;
    const results = await Promise.all(Array.from({ length: 25 }, () => limiter.consume(key, rate)));
    expect(results.filter((result) => result.allowed)).toHaveLength(10);
    const refused = results.find((result) => !result.allowed);
    expect(refused).toMatchObject({ allowed: false });
    if (refused?.allowed === false) expect(refused.retryAfterMs).toBeGreaterThan(0);
    expect(await limiter.consume(`${key}-other`, rate)).toMatchObject({ allowed: true, remaining: 9 });
    await limiter.close();
  });

  it.skipIf(skip)('lets requests through again at the steady rate', async () => {
    const limiter = create();
    const key = `steady-${Math.random()}`;
    await Promise.all(Array.from({ length: 10 }, () => limiter.consume(key, rate)));
    await new Promise((resolve) => setTimeout(resolve, 450));
    const results = await Promise.all(Array.from({ length: 10 }, () => limiter.consume(key, rate)));
    expect(results.filter((result) => result.allowed)).toHaveLength(2);
    await limiter.close();
  });
});

it.skipIf(redisUrl === undefined)('two API instances share one budget through Redis', async () => {
  const instances = [0, 1].map(
    () => new RedisRateLimiter(createRedis(redisUrl ?? '', logger, { waitForConnection: true }), logger),
  );
  const key = `shared-${Math.random()}`;
  const results = await Promise.all(
    instances.flatMap((limiter) =>
      Array.from({ length: 10 }, () => limiter.consume(key, { limit: 10, windowMs: 60_000 })),
    ),
  );
  expect(results.filter((result) => result.allowed)).toHaveLength(10);
  await Promise.all(instances.map((limiter) => limiter.close()));
});

it('keeps limiting in memory while Redis is down', async () => {
  const limiter = new RedisRateLimiter(createRedis('redis://127.0.0.1:1', logger), logger);
  const results = await Promise.all(
    Array.from({ length: 5 }, () => limiter.consume('k', { limit: 3, windowMs: 60_000 })),
  );
  expect(results.filter((result) => result.allowed)).toHaveLength(3);
  await limiter.close();
});
