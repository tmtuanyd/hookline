import { isMigrated, Pool } from '@hookline/platform';
import { Controller, Get, Res, type OnModuleDestroy } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access } from '../auth/auth.guard.js';

@Controller()
@Access('public')
export class HealthController implements OnModuleDestroy {
  #isStopping = false;

  constructor(private readonly pool: Pool) {}

  onModuleDestroy(): void {
    this.#isStopping = true;
  }

  /** Is the process alive? Deliberately checks nothing else: restarting it would not repair a database. */
  @Get('healthz')
  live(): { status: string } {
    return { status: 'ok' };
  }

  /** Should this instance get traffic? No while it stops, and no without a migrated database. */
  @Get('readyz')
  async ready(@Res({ passthrough: true }) reply: FastifyReply): Promise<{ status: string }> {
    const status = this.#isStopping ? 'stopping' : await this.#databaseStatus();
    if (status !== 'ready') void reply.status(503);
    return { status };
  }

  async #databaseStatus(): Promise<'ready' | 'not migrated' | 'database unavailable'> {
    try {
      return (await isMigrated(this.pool)) ? 'ready' : 'not migrated';
    } catch {
      return 'database unavailable';
    }
  }
}
