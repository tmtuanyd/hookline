import {
  bulkReplaySchema,
  deliveryDetailSchema,
  deliveryPageSchema,
  deliveryQuerySchema,
  replayResultSchema,
  type BulkReplay,
  type DeliveryDetail,
  type DeliveryPage,
} from '@hookline/core';
import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Access } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { Returns } from '../http/returns.js';
import { DeliveriesService } from './deliveries.service.js';

@Controller('api/deliveries')
@Access('session')
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  @Get()
  @Returns(deliveryPageSchema, { description: 'One page of deliveries, newest first' })
  list(
    @Scope() scope: WorkspaceScope,
    @Query({ schema: deliveryQuerySchema }) query: z.output<typeof deliveryQuerySchema>,
  ): Promise<DeliveryPage> {
    return this.deliveries.list(scope, query);
  }

  @Get(':id')
  @Returns(deliveryDetailSchema, { description: 'A delivery with every attempt' })
  get(@Scope() scope: WorkspaceScope, @Param('id') id: string): Promise<DeliveryDetail> {
    return this.deliveries.get(scope, id);
  }

  @Post('replay')
  @HttpCode(200)
  @Returns(replayResultSchema, { description: 'How many deliveries were queued again' })
  replayMany(
    @Scope() scope: WorkspaceScope,
    @Body({ schema: bulkReplaySchema }) body: BulkReplay,
  ): Promise<{ replayed: number }> {
    return this.deliveries.replayMany(scope, body);
  }

  @Post(':id/replay')
  @HttpCode(200)
  @Returns(replayResultSchema, { description: 'The delivery was queued again' })
  replay(@Scope() scope: WorkspaceScope, @Param('id') id: string): Promise<{ replayed: number }> {
    return this.deliveries.replay(scope, id);
  }
}
