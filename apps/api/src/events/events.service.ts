import { MAX_EVENT_DATA_BYTES, type DeliveryStatus, type EventReceipt, type SendEvent } from '@hookline/core';
import { firstRow, ingestEvent, Pool, rows, WorkSignal } from '@hookline/platform';
import { Injectable } from '@nestjs/common';
import type { WorkspaceScope } from '../auth/caller.js';
import { ApiException, notFound } from '../http/api-exception.js';

@Injectable()
export class EventsService {
  constructor(
    private readonly pool: Pool,
    private readonly workSignal: WorkSignal,
  ) {}

  /** Returns once the event and its deliveries are stored. Sending happens afterwards, in the worker. */
  async send(
    scope: WorkspaceScope,
    event: SendEvent,
    idempotencyKey: string | null,
  ): Promise<{ receipt: EventReceipt; wasRepeated: boolean }> {
    if (Buffer.byteLength(JSON.stringify(event.data)) > MAX_EVENT_DATA_BYTES) {
      throw new ApiException(
        'payload_too_large',
        'Event data can be at most 64 KB. Send a reference to larger content',
      );
    }
    const result = await ingestEvent(this.pool, { ...scope, ...event, idempotencyKey, simulated: false });
    switch (result.status) {
      case 'idempotency_conflict':
        throw new ApiException(
          'idempotency_conflict',
          'This idempotency key was already used for a different event. Use a new key for each event',
        );
      case 'quota_reached':
        throw new ApiException(
          'limit_reached',
          'This demo workspace has used all its events. Open a new one',
        );
      case 'created':
        this.workSignal.send();
        return { receipt: await this.get(scope, result.eventId), wasRepeated: false };
      case 'repeated':
        return { receipt: await this.get(scope, result.eventId), wasRepeated: true };
    }
  }

  async get(scope: WorkspaceScope, id: string): Promise<EventReceipt> {
    const event = await firstRow<{ id: string; type: string; created_at: Date }>(
      this.pool,
      'select id, type, created_at from events where workspace_id = $1 and id = $2',
      [scope.workspaceId, id],
    );
    if (event === null) throw notFound('Event');
    const deliveries = await rows<{
      id: string;
      endpointId: string;
      status: DeliveryStatus;
      attemptCount: number;
    }>(
      this.pool,
      `select id, endpoint_id as "endpointId", status, attempt_count as "attemptCount"
       from deliveries where event_id = $1 order by id`,
      [id],
    );
    return { id: event.id, type: event.type, createdAt: event.created_at.toISOString(), deliveries };
  }
}
