import { createServer, type Server } from 'node:http';
import { InjectLogger, Pool, type Logger } from '@hookline/platform';
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { WORKER_CONFIG, type WorkerConfig } from './config.js';

/** Health endpoints for an orchestrator. The worker serves no other HTTP. */
@Injectable()
export class HealthServer implements OnApplicationBootstrap, OnModuleDestroy, OnApplicationShutdown {
  #server: Server | null = null;
  #isStopping = false;

  constructor(
    private readonly pool: Pool,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @InjectLogger() private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    const port = this.config.WORKER_HEALTH_PORT;
    if (port === undefined) return;
    this.#server = createServer((request, response) => {
      if (request.url === '/healthz') return void response.writeHead(200).end('ok');
      if (request.url !== '/readyz') return void response.writeHead(404).end();
      this.#isReady().then(
        (ready) => response.writeHead(ready ? 200 : 503).end(ready ? 'ready' : 'stopping'),
        () => response.writeHead(503).end('database unavailable'),
      );
    }).listen(port, () => this.logger.info({ port }, 'health server listening'));
  }

  onModuleDestroy(): void {
    this.#isStopping = true;
  }

  onApplicationShutdown(): void {
    this.#server?.close();
  }

  async #isReady(): Promise<boolean> {
    if (this.#isStopping) return false;
    await this.pool.query('select 1');
    return true;
  }
}
