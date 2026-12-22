import {
  type AttemptDetail,
  type AttemptSummary,
  type AttemptTrigger,
  type AttemptOutcome,
  type BulkReplay,
  type DeadReason,
  type Delivery,
  type DeliveryDetail,
  type DeliveryFilter,
  type DeliveryPage,
  type DeliveryStatus,
} from '@hookline/core';
import { firstRow, Pool, replayDeliveries, rows, WorkSignal } from '@hookline/platform';
import { Injectable } from '@nestjs/common';
import type { WorkspaceScope } from '../auth/caller.js';
import { ApiException, notFound } from '../http/api-exception.js';

type DeliveryRow = {
  id: string;
  event_id: string;
  event_type: string;
  endpoint_id: string;
  endpoint_name: string;
  status: DeliveryStatus;
  dead_reason: DeadReason | null;
  simulated: boolean;
  created_at: Date;
  finished_at: Date | null;
  next_attempt_at: Date;
  attempts_left: number;
};

type AttemptRow = {
  delivery_id: string;
  number: number;
  trigger: AttemptTrigger;
  outcome: AttemptOutcome;
  status_code: number | null;
  started_at: Date;
  duration_ms: number | null;
  retry_at: Date | null;
};

type AttemptDetailRow = AttemptRow & {
  error: string | null;
  request_url: string | null;
  request_headers: Record<string, string> | null;
  response_headers: Record<string, string> | null;
  response_body: string | null;
  response_truncated: boolean;
  worker_id: string;
  trace_id: string | null;
};

const DELIVERY_COLUMNS = `d.id, d.event_id, ev.type as event_type, d.endpoint_id, e.name as endpoint_name,
  d.status, d.dead_reason, ev.simulated, d.created_at, d.finished_at, d.next_attempt_at, d.attempts_left`;

@Injectable()
export class DeliveriesService {
  constructor(
    private readonly pool: Pool,
    private readonly workSignal: WorkSignal,
  ) {}

  /** Newest first. The cursor is the last id of the previous page, so new deliveries cannot shift the pages. */
  async list(
    scope: WorkspaceScope,
    query: DeliveryFilter & { cursor?: string | undefined; limit: number },
  ): Promise<DeliveryPage> {
    const found = await rows<DeliveryRow>(
      this.pool,
      `select ${DELIVERY_COLUMNS}
       from deliveries d
       join events ev on ev.id = d.event_id
       join endpoints e on e.id = d.endpoint_id
       where d.workspace_id = $1
         and ($2::text is null or d.status = $2)
         and ($3::text is null or d.endpoint_id = $3)
         and ($4::text is null or ev.type = $4)
         and ($5::text is null or d.id < $5)
       order by d.id desc
       limit $6`,
      [scope.workspaceId, query.status, query.endpointId, query.eventType, query.cursor, query.limit + 1],
    );
    const page = found.slice(0, query.limit);
    const attempts = await this.#attemptsOf(page.map((row) => row.id));
    return {
      deliveries: page.map((row) => toDelivery(row, attempts.get(row.id) ?? [])),
      nextCursor: found.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(scope: WorkspaceScope, id: string): Promise<DeliveryDetail> {
    const row = await firstRow<
      DeliveryRow & {
        body: string;
        held_until: Date | null;
        is_built_in: boolean;
        requests_accepted: number | null;
      }
    >(
      this.pool,
      `select ${DELIVERY_COLUMNS}, ev.body, e.receiver is not null as is_built_in, r.requests_accepted,
              case when d.status = 'pending' and e.breaker_state = 'open' and e.open_until > d.next_attempt_at
                   then e.open_until end as held_until
       from deliveries d
       join events ev on ev.id = d.event_id
       join endpoints e on e.id = d.endpoint_id
       left join receiver_log r on r.endpoint_id = d.endpoint_id and r.webhook_id = d.event_id
       where d.workspace_id = $1 and d.id = $2`,
      [scope.workspaceId, id],
    );
    if (row === null) throw notFound('Delivery');
    const attempts = await rows<AttemptDetailRow>(
      this.pool,
      `select delivery_id, number, trigger, outcome, status_code, started_at, duration_ms, retry_at, error, request_url,
              request_headers, response_headers, response_body, response_truncated, worker_id, trace_id
       from attempts where delivery_id = $1 order by number`,
      [id],
    );
    const accepted = row.requests_accepted ?? 0;
    return {
      ...toDelivery(row, []),
      body: row.body,
      heldUntil: row.held_until?.toISOString() ?? null,
      receiverLog: row.is_built_in
        ? { requestsAccepted: accepted, timesProcessed: Math.min(accepted, 1) }
        : null,
      attempts: attempts.map(toAttemptDetail),
    };
  }

  async replay(scope: WorkspaceScope, id: string): Promise<{ replayed: number }> {
    const replayed = await replayDeliveries(this.pool, scope, { ids: [id] });
    if (replayed === 0) {
      const delivery = await firstRow(
        this.pool,
        'select id from deliveries where workspace_id = $1 and id = $2',
        [scope.workspaceId, id],
      );
      if (delivery === null) throw notFound('Delivery');
      throw new ApiException(
        'conflict',
        'This delivery is still in progress. It can be replayed once it has finished',
      );
    }
    this.workSignal.send();
    return { replayed };
  }

  /** Deliveries that are in progress or belong to somebody else are skipped, so the count can be lower than asked. */
  async replayMany(scope: WorkspaceScope, selection: BulkReplay): Promise<{ replayed: number }> {
    const replayed = await replayDeliveries(
      this.pool,
      scope,
      'ids' in selection ? selection : { allDead: true, endpointId: selection.endpointId ?? null },
    );
    if (replayed > 0) this.workSignal.send();
    return { replayed };
  }

  async #attemptsOf(deliveryIds: string[]): Promise<Map<string, AttemptSummary[]>> {
    const found = await rows<AttemptRow>(
      this.pool,
      `select delivery_id, number, trigger, outcome, status_code, started_at, duration_ms, retry_at
       from attempts where delivery_id = any($1) order by delivery_id, number`,
      [deliveryIds],
    );
    const byDelivery = new Map<string, AttemptSummary[]>();
    for (const row of found) {
      const attempts = byDelivery.get(row.delivery_id);
      if (attempts === undefined) byDelivery.set(row.delivery_id, [toAttemptSummary(row)]);
      else attempts.push(toAttemptSummary(row));
    }
    return byDelivery;
  }
}

function toDelivery(row: DeliveryRow, attempts: AttemptSummary[]): Delivery {
  return {
    id: row.id,
    eventId: row.event_id,
    eventType: row.event_type,
    endpointId: row.endpoint_id,
    endpointName: row.endpoint_name,
    status: row.status,
    deadReason: row.dead_reason,
    simulated: row.simulated,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
    nextAttemptAt: row.status === 'pending' ? row.next_attempt_at.toISOString() : null,
    attemptsLeft: row.attempts_left,
    attempts,
  };
}

function toAttemptSummary(row: AttemptRow): AttemptSummary {
  return {
    number: row.number,
    trigger: row.trigger,
    outcome: row.outcome,
    statusCode: row.status_code,
    startedAt: row.started_at.toISOString(),
    durationMs: row.duration_ms,
    retryAt: row.retry_at?.toISOString() ?? null,
  };
}

function toAttemptDetail(row: AttemptDetailRow): AttemptDetail {
  return {
    ...toAttemptSummary(row),
    error: row.error,
    requestUrl: row.request_url,
    requestHeaders: row.request_headers,
    responseHeaders: row.response_headers,
    responseBody: row.response_body,
    responseTruncated: row.response_truncated,
    workerId: row.worker_id,
    traceId: row.trace_id === '' ? null : row.trace_id,
  };
}
