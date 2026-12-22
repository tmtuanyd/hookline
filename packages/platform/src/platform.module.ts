import { Global, Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { encryptionKey, type SharedConfig } from './config.js';
import { SecretBox } from './crypto.js';
import { createPool, Pool } from './db.js';
import { createLogger, type Logger } from './logger.js';
import { createRedis, MessageBus, PostgresMessageBus, RedisMessageBus } from './message-bus.js';
import { MemoryRateLimiter, RateLimiter, RedisRateLimiter } from './rate-limiter.js';
import { WorkSignal } from './work-signal.js';

export const LOGGER = Symbol('LOGGER');

/**
 * The connections and shared services of one process, for the API and the
 * worker alike. This is the only place that knows whether Redis is present.
 */
@Global()
@Module({})
export class PlatformModule implements OnApplicationShutdown {
  constructor(
    private readonly pool: Pool,
    private readonly bus: MessageBus,
    private readonly rateLimiter: RateLimiter,
  ) {}

  static register(config: SharedConfig, options: { service: string; maxConnections: number }): DynamicModule {
    const logger = createLogger(options.service, config.LOG_LEVEL);
    const pool = createPool({
      url: config.DATABASE_URL,
      max: options.maxConnections,
      applicationName: options.service,
    });
    const redisUrl = config.REDIS_URL;
    const bus =
      redisUrl === undefined
        ? new PostgresMessageBus({ pool, url: config.DATABASE_URL, logger })
        : new RedisMessageBus({ url: redisUrl, logger });
    const rateLimiter =
      redisUrl === undefined
        ? new MemoryRateLimiter()
        : new RedisRateLimiter(createRedis(redisUrl, logger), logger);
    const providers = [
      { provide: LOGGER, useValue: logger },
      { provide: Pool, useValue: pool },
      { provide: MessageBus, useValue: bus },
      { provide: RateLimiter, useValue: rateLimiter },
      { provide: SecretBox, useValue: new SecretBox(encryptionKey(config)) },
      { provide: WorkSignal, useValue: new WorkSignal(bus, logger) },
    ];
    return { module: PlatformModule, providers, exports: providers.map((provider) => provider.provide) };
  }

  /** Nest runs this last, after requests and deliveries have drained. */
  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.bus.close(), this.rateLimiter.close()]);
    await this.pool.end();
  }
}

export const InjectLogger = (): ParameterDecorator => Inject(LOGGER);
export type { Logger };
