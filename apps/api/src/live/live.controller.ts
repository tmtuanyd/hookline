import { recentAttemptsSchema, type LaneAttempt } from '@hookline/core';
import { Controller, Get, Headers, Query, Sse } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { z } from 'zod';
import { Access } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { Returns } from '../http/returns.js';
import { LiveService, type LiveEvent } from './live.service.js';

const RECENT_MS = 150_000;

/** A resume position is advisory. Anything unreadable means "start from now", not an error. */
const resumeSchema = z.coerce.number().int().positive().nullable().catch(null);

@Controller('api')
@Access('session')
export class LiveController {
  constructor(private readonly live: LiveService) {}

  /**
   * The browser sends Last-Event-ID when it reconnects by itself. `since` is for
   * the cases in which the dashboard opens a new connection on purpose.
   */
  @Sse('live')
  open(
    @Scope() scope: WorkspaceScope,
    @Headers('last-event-id') lastEventId: string | undefined,
    @Query('since') since: string | undefined,
  ): Observable<LiveEvent> {
    return this.live.open(scope, resumeSchema.parse(lastEventId ?? since ?? null));
  }

  @Get('recent-attempts')
  @Returns(recentAttemptsSchema, { description: 'Attempts of the last minutes, oldest first' })
  async recent(@Scope() scope: WorkspaceScope): Promise<{ serverTime: string; attempts: LaneAttempt[] }> {
    // Read before the query, so a stream opened from this time overlaps it and leaves no gap.
    const now = Date.now();
    return {
      serverTime: new Date(now).toISOString(),
      attempts: await this.live.recentAttempts(scope, now - RECENT_MS),
    };
  }
}
