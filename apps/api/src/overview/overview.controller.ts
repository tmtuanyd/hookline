import { overviewQuerySchema, overviewSchema, type Overview, type OverviewWindow } from '@hookline/core';
import { Controller, Get, Query } from '@nestjs/common';
import { Access } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { Returns } from '../http/returns.js';
import { OverviewService } from './overview.service.js';

@Controller('api/overview')
@Access('session')
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  @Get()
  @Returns(overviewSchema, { description: 'Traffic, success and latency per endpoint' })
  get(
    @Scope() scope: WorkspaceScope,
    @Query({ schema: overviewQuerySchema }) query: { window: OverviewWindow },
  ): Promise<Overview> {
    return this.overview.get(scope, query.window);
  }
}
