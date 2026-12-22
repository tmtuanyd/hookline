import {
  apiErrorSchema,
  eventReceiptSchema,
  idempotencyKeySchema,
  replayResultSchema,
  sendEventSchema,
  type EventReceipt,
  type SendEvent,
} from '@hookline/core';
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { Access } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { DeliveriesService } from '../deliveries/deliveries.service.js';
import { ApiException } from '../http/api-exception.js';
import { Returns } from '../http/returns.js';
import { EventsService } from './events.service.js';

const failure = (status: number, description: string): MethodDecorator & ClassDecorator =>
  ApiResponse({ status, description, standardSchema: apiErrorSchema });

/** Nest validates bodies and queries by schema, but not single headers. */
function parseIdempotencyKey(header: string | undefined): string | null {
  if (header === undefined) return null;
  const parsed = idempotencyKeySchema.safeParse(header);
  if (parsed.success) return parsed.data;
  const message = parsed.error.issues[0]?.message ?? 'Not a valid idempotency key';
  throw new ApiException('invalid_request', message, [{ path: 'Idempotency-Key', message }]);
}

/** The API that customers call from their own servers. Versioned, and the only part in the OpenAPI document. */
@Controller('v1')
@Access('api_key')
@ApiBearerAuth()
@ApiTags('Events')
@failure(401, 'The API key is missing, unknown or revoked')
@failure(429, 'Too many requests. Wait for the number of seconds in Retry-After')
export class PublicApiController {
  constructor(
    private readonly events: EventsService,
    private readonly deliveries: DeliveriesService,
  ) {}

  @Post('events')
  @HttpCode(202)
  @ApiOperation({
    operationId: 'sendEvent',
    summary: 'Send an event',
    description:
      'Stores the event and one delivery for each subscribed endpoint, then answers. Delivery happens afterwards, at least once.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Repeating a request with the same key and body returns the first event instead of creating another.',
  })
  @Returns(eventReceiptSchema, { status: 202, description: 'The event is stored and will be delivered' })
  @failure(400, 'The body or the idempotency key is not valid. `details` names each field')
  @failure(403, 'The workspace has used all its events')
  @failure(413, 'The event data is larger than 64 KB')
  @failure(422, 'The idempotency key was used before with a different body')
  async send(
    @Scope() scope: WorkspaceScope,
    @Body({ schema: sendEventSchema }) event: SendEvent,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<EventReceipt> {
    const { receipt, wasRepeated } = await this.events.send(
      scope,
      event,
      parseIdempotencyKey(idempotencyKey),
    );
    if (wasRepeated) void reply.header('idempotency-replayed', 'true');
    return receipt;
  }

  @Get('events/:id')
  @ApiOperation({ operationId: 'getEvent', summary: 'Get an event and the state of its deliveries' })
  @Returns(eventReceiptSchema, { description: 'The event' })
  @failure(404, 'There is no such event in this workspace')
  get(@Scope() scope: WorkspaceScope, @Param('id') id: string): Promise<EventReceipt> {
    return this.events.get(scope, id);
  }

  @Post('deliveries/:id/replay')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'replayDelivery',
    summary: 'Replay a delivery',
    description: 'Queues a finished delivery again with a fresh set of attempts and the same webhook-id.',
  })
  @Returns(replayResultSchema, { description: 'The delivery was queued again' })
  @failure(404, 'There is no such delivery in this workspace')
  @failure(409, 'The delivery is still in progress')
  replay(@Scope() scope: WorkspaceScope, @Param('id') id: string): Promise<{ replayed: number }> {
    return this.deliveries.replay(scope, id);
  }
}
