import { DELIVERY_POLICIES, type ReceiverBehaviour } from '@hookline/core';
import { newId, sampleEvent, signedHeaders, type Queryable, type SecretBox } from '@hookline/platform';
import { insertEndpoint } from '../endpoints/endpoint-store.js';
import { simulateEndpointHistory, type HistoryEvent, type SimulatedDelivery } from './history.js';

const MINUTE = 60_000;
const HISTORY_MS = 60 * MINUTE;
const MEAN_EVENT_GAP_MS = 13_000;

/** One endpoint per behaviour. The two broken ones subscribe to rare events, or their backlog would drown the rest. */
const DEMO_ENDPOINTS: readonly { name: string; receiver: ReceiverBehaviour; eventTypes: string[] }[] = [
  { name: 'Billing ledger', receiver: 'healthy', eventTypes: [] },
  { name: 'Warehouse', receiver: 'flaky', eventTypes: ['order.created', 'order.shipped'] },
  { name: 'Customer emails', receiver: 'recovering', eventTypes: ['order.shipped', 'invoice.paid'] },
  { name: 'CRM sync', receiver: 'slow', eventTypes: ['subscription.updated', 'order.created'] },
  { name: 'Fraud screening', receiver: 'failing', eventTypes: ['invoice.payment_failed'] },
  { name: 'Analytics export', receiver: 'timeout', eventTypes: ['subscription.updated'] },
];

type SeededEvent = HistoryEvent & { body: string };

/** Gives a new demo workspace its endpoints and an hour of simulated history. Call it inside a transaction. */
export async function seedDemoWorkspace(
  db: Queryable,
  secrets: SecretBox,
  options: { workspaceId: string; now: Date; random: () => number },
): Promise<void> {
  const { workspaceId, now, random } = options;
  const events = sampleHistory(now, random);
  await insertEvents(db, workspaceId, events);

  const bodies = new Map(events.map((event) => [event.id, event.body]));
  for (const demo of DEMO_ENDPOINTS) {
    const { id, secret } = await insertEndpoint(db, secrets, {
      workspaceId,
      name: demo.name,
      target: { kind: 'receiver', receiver: demo.receiver },
      eventTypes: demo.eventTypes,
    });
    const { deliveries, breaker } = simulateEndpointHistory({
      endpoint: {
        id,
        receiver: demo.receiver,
        eventTypes: demo.eventTypes,
        outageAt: new Date(now.getTime() - 21 * MINUTE),
      },
      events,
      policy: DELIVERY_POLICIES.demo,
      now,
      random,
    });
    await insertDeliveries(db, { workspaceId, endpointId: id, secret, deliveries, bodies });
    if (breaker.state === 'open') {
      await db.query(
        "update endpoints set breaker_state = 'open', open_until = $2, open_count = $3 where id = $1",
        [id, breaker.openUntil, breaker.openCount],
      );
    }
  }
}

function sampleHistory(now: Date, random: () => number): SeededEvent[] {
  const events: SeededEvent[] = [];
  for (let at = now.getTime() - HISTORY_MS; at < now.getTime(); at += MEAN_EVENT_GAP_MS * 2 * random() + 50) {
    const { type, data } = sampleEvent(random);
    const createdAt = new Date(at);
    events.push({
      id: newId('evt', at),
      type,
      at: createdAt,
      body: JSON.stringify({ type, timestamp: createdAt.toISOString(), data }),
    });
  }
  return events;
}

async function insertEvents(db: Queryable, workspaceId: string, events: SeededEvent[]): Promise<void> {
  await db.query(
    `insert into events (id, workspace_id, type, body, simulated, created_at)
     select id, $1, type, body, true, at
     from json_to_recordset($2) as t(id text, type text, body text, at timestamptz)`,
    [workspaceId, JSON.stringify(events)],
  );
}

async function insertDeliveries(
  db: Queryable,
  options: {
    workspaceId: string;
    endpointId: string;
    secret: string;
    deliveries: SimulatedDelivery[];
    bodies: ReadonlyMap<string, string>;
  },
): Promise<void> {
  const { workspaceId, endpointId, secret, bodies } = options;
  const deliveries = options.deliveries.map((delivery) => ({
    id: newId('dlv', delivery.createdAt.getTime()),
    ...delivery,
  }));
  await db.query(
    `insert into deliveries (id, workspace_id, event_id, endpoint_id, status, dead_reason, attempt_count, attempts_left,
                             next_trigger, next_attempt_at, expires_at, created_at, finished_at)
     select id, $1, event_id, $2, status, dead_reason, attempt_count, attempts_left,
            case when attempt_count = 0 then 'first' else 'retry' end, due_at,
            created_at + $4 * interval '1 millisecond', created_at, finished_at
     from json_to_recordset($3) as t(id text, event_id text, status text, dead_reason text, attempt_count int,
                                     attempts_left int, due_at timestamptz, created_at timestamptz, finished_at timestamptz)`,
    [
      workspaceId,
      endpointId,
      JSON.stringify(
        deliveries.map((delivery) => ({
          id: delivery.id,
          event_id: delivery.eventId,
          status: delivery.end?.status ?? 'pending',
          dead_reason: delivery.end?.status === 'dead' ? delivery.end.reason : null,
          attempt_count: delivery.attempts.length,
          attempts_left: delivery.attemptsLeft,
          due_at: delivery.dueAt,
          created_at: delivery.createdAt,
          finished_at: delivery.finishedAt,
        })),
      ),
      DELIVERY_POLICIES.demo.maxAgeMs,
    ],
  );

  const attempts = await Promise.all(
    deliveries.flatMap((delivery) =>
      delivery.attempts.map(async (attempt) => ({
        delivery_id: delivery.id,
        number: attempt.number,
        trigger: attempt.trigger,
        outcome: attempt.result.outcome,
        started_at: attempt.startedAt,
        duration_ms: attempt.durationMs,
        status_code: 'statusCode' in attempt.result ? attempt.result.statusCode : null,
        error: 'error' in attempt.result ? attempt.result.error : null,
        retry_at: attempt.retryAt,
        // Really signed, so a visitor can verify a sample delivery with the endpoint's secret.
        request_headers: await signedHeaders({
          eventId: delivery.eventId,
          body: bodies.get(delivery.eventId) ?? '',
          at: attempt.startedAt,
          secrets: [secret],
        }),
        response_headers:
          attempt.responseBody === null ? null : { 'content-type': 'application/json; charset=utf-8' },
        response_body: attempt.responseBody,
      })),
    ),
  );
  await db.query(
    `insert into attempts (delivery_id, number, workspace_id, endpoint_id, trigger, outcome, started_at, duration_ms,
                           status_code, error, retry_at, request_url, request_headers, response_headers, response_body, worker_id)
     select delivery_id, number, $1, $2, trigger, outcome, started_at, duration_ms, status_code, error, retry_at,
            '/receivers/' || $2, request_headers, response_headers, response_body, 'sample history'
     from json_to_recordset($3) as t(delivery_id text, number int, trigger text, outcome text, started_at timestamptz,
                                     duration_ms int, status_code int, error text, retry_at timestamptz,
                                     request_headers jsonb, response_headers jsonb, response_body text)`,
    [workspaceId, endpointId, JSON.stringify(attempts)],
  );
}
