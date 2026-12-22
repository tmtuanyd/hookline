import { createHash } from 'node:crypto';
import { DELIVERY_POLICIES, type Plan } from '@hookline/core';
import { inTransaction, firstRow, rows, type Pool, type Queryable } from './db.js';
import { newId } from './ids.js';
import { currentTraceparent } from './telemetry.js';

export type NewEvent = {
  workspaceId: string;
  plan: Plan;
  type: string;
  data: Record<string, unknown>;
  idempotencyKey: string | null;
  simulated: boolean;
};

export type IngestResult =
  | { status: 'created'; eventId: string }
  /** The same idempotency key and content were seen before. Nothing new was stored. */
  | { status: 'repeated'; eventId: string }
  | { status: 'idempotency_conflict' }
  | { status: 'quota_reached' };

class QuotaReached extends Error {}

/**
 * Stores an event and one delivery per subscribed endpoint in one transaction.
 * Once this returns, the deliveries are durable and will be attempted: there is
 * no moment at which the event exists but its queue entries do not.
 */
export async function ingestEvent(pool: Pool, event: NewEvent): Promise<IngestResult> {
  try {
    return await inTransaction(pool, (db) => store(db, event));
  } catch (error) {
    if (error instanceof QuotaReached) return { status: 'quota_reached' };
    throw error;
  }
}

async function store(db: Queryable, event: NewEvent): Promise<IngestResult> {
  const createdAt = new Date();
  const eventId = newId('evt', createdAt.getTime());
  const requestHash = hashRequest(event);

  // A concurrent request with the same key waits here until the first one commits.
  const inserted = await firstRow<{ id: string }>(
    db,
    `insert into events (id, workspace_id, type, body, idempotency_key, request_hash, simulated, traceparent, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (workspace_id, idempotency_key) do nothing
     returning id`,
    [
      eventId,
      event.workspaceId,
      event.type,
      JSON.stringify({ type: event.type, timestamp: createdAt.toISOString(), data: event.data }),
      event.idempotencyKey,
      event.idempotencyKey === null ? null : requestHash,
      event.simulated,
      currentTraceparent(),
      createdAt,
    ],
  );
  if (inserted === null) {
    const original = await firstRow<{ id: string; request_hash: Buffer }>(
      db,
      'select id, request_hash from events where workspace_id = $1 and idempotency_key = $2',
      [event.workspaceId, event.idempotencyKey],
    );
    if (original === null) throw new Error('The conflicting event disappeared');
    if (!original.request_hash.equals(requestHash)) return { status: 'idempotency_conflict' };
    return { status: 'repeated', eventId: original.id };
  }

  if (!event.simulated) await spendQuota(db, event.workspaceId);

  const endpoints = await rows<{ id: string }>(
    db,
    `select id from endpoints
     where workspace_id = $1 and enabled and (event_types = '{}' or $2 = any(event_types))`,
    [event.workspaceId, event.type],
  );
  if (endpoints.length > 0) {
    const policy = DELIVERY_POLICIES[event.plan];
    await db.query(
      `insert into deliveries (id, workspace_id, event_id, endpoint_id, attempts_left, next_attempt_at, created_at, expires_at)
       select t.id, $3, $4, t.endpoint_id, $5, $6, $6, $7
       from unnest($1::text[], $2::text[]) as t(id, endpoint_id)`,
      [
        endpoints.map(() => newId('dlv', createdAt.getTime())),
        endpoints.map((endpoint) => endpoint.id),
        event.workspaceId,
        eventId,
        policy.maxAttempts,
        createdAt,
        new Date(createdAt.getTime() + policy.maxAgeMs),
      ],
    );
  }
  return { status: 'created', eventId };
}

/** Workspaces without a quota skip the row lock, so their ingestion is not serialised. */
async function spendQuota(db: Queryable, workspaceId: string): Promise<void> {
  const workspace = await firstRow<{ event_quota: number | null }>(
    db,
    'select event_quota from workspaces where id = $1',
    [workspaceId],
  );
  if (workspace?.event_quota == null) return;
  const spent = await firstRow(
    db,
    'update workspaces set events_used = events_used + 1 where id = $1 and events_used < event_quota returning id',
    [workspaceId],
  );
  if (spent === null) throw new QuotaReached();
}

function hashRequest(event: NewEvent): Buffer {
  return createHash('sha256')
    .update(JSON.stringify([event.type, event.data]))
    .digest();
}
