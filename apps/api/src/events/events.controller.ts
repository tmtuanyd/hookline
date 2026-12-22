import { eventReceiptSchema, sendEventSchema, type EventReceipt, type SendEvent } from '@hookline/core';
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Access } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { Returns } from '../http/returns.js';
import { EventsService } from './events.service.js';

/** Sending from the dashboard. The same service as the public API, signed in with the session. */
@Controller('api/events')
@Access('session')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post()
  @HttpCode(202)
  @Returns(eventReceiptSchema, { status: 202, description: 'The stored event' })
  async send(
    @Scope() scope: WorkspaceScope,
    @Body({ schema: sendEventSchema }) event: SendEvent,
  ): Promise<EventReceipt> {
    return (await this.events.send(scope, event, null)).receipt;
  }
}
