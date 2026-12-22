import {
  availableSlots,
  DELIVERY_POLICIES,
  nextStep,
  onClaimed,
  recordAttempt,
  retryDelayMs,
  shareCapacity,
  verdictOf,
  type AttemptOutcome,
  type AttemptResult,
  type AttemptTrigger,
  type Breaker,
  type DeadReason,
  type DeliveryStatus,
  type LaneAttempt,
  type NextStep,
  type Plan,
  type ReceiverBehaviour,
} from '@hookline/core';
import { firstRow, inTransaction, rows, type Pool, type Queryable } from './db.js';

/**
 * The delivery queue. A row in `deliveries` is the queue entry, and moves
 *
 *   pending ──claim──▶ delivering ──▶ succeeded
 *      ▲                   │
 *      ├──────retry────────┼──▶ dead ──replay──▶ pending
 *      └──lease expired────┘
 *
 * Guarantee: at least once. A worker can die after the receiver accepted a
 * request but before the result was stored; the lease then expires and the
 * delivery is sent again with the same webhook-id.
 */

/** How many endpoints one claim looks at. More only matters when many have due work at once. */
const ENDPOINTS_PER_CLAIM = 50;

export type DeliveryJob = {
  deliveryId: string;
  workspaceId: string;
  plan: Plan;
  endpointId: string;
  target: { kind: 'receiver'; receiver: ReceiverBehaviour } | { kind: 'external'; url: string };
  eventId: string;
  eventType: string;
  body: string;
  traceparent: string | null;
  attemptNumber: number;
  attemptsLeft: number;
  trigger: AttemptTrigger;
  /** When the attempt became due and when it was claimed: the difference is the queue wait. */
  dueAt: Date;
  startedAt: Date;
  /** Current secret first, then the ones still valid during a rotation. */
  sealedSecrets: { id: string; ciphertext: Buffer }[];
  /** A dashboard is open on this workspace, so live messages are worth sending. */
  isWatched: boolean;
};

export type AttemptLog = {
  durationMs: number;
  requestUrl: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  responseTruncated: boolean;
};

type BreakerRow = {
  breaker_state: Breaker['state'];
  consecutive_failures: number;
  open_until: Date | null;
  open_count: number;
};
const BREAKER_COLUMNS = 'breaker_state, consecutive_failures, open_until, open_count';

export function toBreaker(row: BreakerRow): Breaker {
  switch (row.breaker_state) {
    case 'closed':
      return { state: 'closed', consecutiveFailures: row.consecutive_failures };
    case 'open':
      if (row.open_until === null) throw new Error('An open breaker must have an end');
      return { state: 'open', openUntil: row.open_until, openCount: row.open_count };
    case 'half_open':
      return { state: 'half_open', openCount: row.open_count };
  }
}

async function saveBreaker(db: Queryable, endpointId: string, breaker: Breaker): Promise<void> {
  await db.query(
    `update endpoints set breaker_state = $2, consecutive_failures = $3, open_until = $4, open_count = $5
     where id = $1`,
    [
      endpointId,
      breaker.state,
      breaker.state === 'closed' ? breaker.consecutiveFailures : 0,
      breaker.state === 'open' ? breaker.openUntil : null,
      breaker.state === 'closed' ? 0 : breaker.openCount,
    ],
  );
}

/**
 * Takes up to `capacity` due deliveries for this worker.
 *
 * Endpoints are locked first, then their deliveries. Holding the endpoint row
 * makes its in-flight limit exact across workers, and SKIP LOCKED sends a
 * second worker to other endpoints instead of making it wait.
 */
export function claimDeliveries(
  pool: Pool,
  options: { workerId: string; capacity: number; leaseGraceMs: number },
): Promise<DeliveryJob[]> {
  return inTransaction(pool, async (db) => {
    const candidates = await rows<BreakerRow & { id: string; plan: Plan; now: Date }>(
      db,
      `select e.id, w.plan, clock_timestamp() as now,
              e.breaker_state, e.consecutive_failures, e.open_until, e.open_count
       from endpoints e join workspaces w on w.id = e.workspace_id
       where e.enabled
         and (e.breaker_state <> 'open' or e.open_until <= now())
         and exists (select 1 from deliveries d
                     where d.endpoint_id = e.id and d.status = 'pending' and d.next_attempt_at <= now())
       order by e.last_polled_at
       limit $1
       for no key update of e skip locked`,
      [ENDPOINTS_PER_CLAIM],
    );
    if (candidates.length === 0) return [];

    const endpointIds = candidates.map((candidate) => candidate.id);
    // A separate statement on purpose: it sees everything committed before the locks were taken.
    const inFlight = new Map(
      (
        await rows<{ endpoint_id: string; count: number }>(
          db,
          `select endpoint_id, count(*)::int as count from deliveries
           where endpoint_id = any($1) and status = 'delivering' group by endpoint_id`,
          [endpointIds],
        )
      ).map((row) => [row.endpoint_id, row.count]),
    );
    const slots = shareCapacity(
      options.capacity,
      candidates.map((candidate) =>
        availableSlots({
          breaker: toBreaker(candidate),
          inFlight: inFlight.get(candidate.id) ?? 0,
          maxInFlight: DELIVERY_POLICIES[candidate.plan].maxInFlightPerEndpoint,
          now: candidate.now,
        }),
      ),
    );
    // Also for endpoints that got no slots, or they would stay at the front and crowd out others.
    await db.query('update endpoints set last_polled_at = clock_timestamp() where id = any($1)', [
      endpointIds,
    ]);

    const jobs = await claimForEndpoints(db, {
      workerId: options.workerId,
      endpointIds,
      slots,
      leaseMs: candidates.map(
        (candidate) => DELIVERY_POLICIES[candidate.plan].timeoutMs + options.leaseGraceMs,
      ),
    });

    const claimedFrom = new Set(jobs.map((job) => job.endpointId));
    for (const candidate of candidates) {
      const breaker = toBreaker(candidate);
      const after = onClaimed(breaker);
      if (after !== breaker && claimedFrom.has(candidate.id)) await saveBreaker(db, candidate.id, after);
    }
    return jobs;
  });
}

type ClaimedRow = {
  id: string;
  workspace_id: string;
  plan: Plan;
  endpoint_id: string;
  external_url: string | null;
  receiver: ReceiverBehaviour | null;
  event_id: string;
  event_type: string;
  body: string;
  traceparent: string | null;
  attempt_count: number;
  attempts_left: number;
  next_trigger: AttemptTrigger;
  due_at: Date;
  started_at: Date;
  secrets: { id: string; ciphertext: string }[];
  is_watched: boolean;
};

async function claimForEndpoints(
  db: Queryable,
  options: { workerId: string; endpointIds: string[]; slots: number[]; leaseMs: number[] },
): Promise<DeliveryJob[]> {
  const claimed = await rows<ClaimedRow>(
    db,
    `with share as (
       select * from unnest($1::text[], $2::int[], $3::int[]) as t(endpoint_id, slots, lease_ms)
     ), due as (
       select d.id, share.lease_ms
       from share cross join lateral (
         select id from deliveries
         where endpoint_id = share.endpoint_id and status = 'pending' and next_attempt_at <= now()
         order by next_attempt_at
         limit share.slots
         for update skip locked
       ) d
     ), claimed as (
       update deliveries d
       set status = 'delivering',
           attempt_count = d.attempt_count + 1,
           attempts_left = d.attempts_left - 1,
           lease_expires_at = clock_timestamp() + due.lease_ms * interval '1 millisecond'
       from due where d.id = due.id
       returning d.*
     ), started as (
       insert into attempts (delivery_id, number, workspace_id, endpoint_id, trigger, worker_id, trace_id)
       select c.id, c.attempt_count, c.workspace_id, c.endpoint_id, c.next_trigger, $4, split_part(ev.traceparent, '-', 2)
       from claimed c join events ev on ev.id = c.event_id
       returning delivery_id, started_at
     )
     select c.id, c.workspace_id, w.plan, c.endpoint_id, e.external_url, e.receiver,
            c.event_id, ev.type as event_type, ev.body, ev.traceparent,
            c.attempt_count, c.attempts_left, c.next_trigger, c.next_attempt_at as due_at, s.started_at,
            coalesce(w.last_seen_at > now() - interval '30 seconds', false) as is_watched,
            (select json_agg(json_build_object('id', k.id, 'ciphertext', encode(k.ciphertext, 'base64'))
                             order by k.expires_at desc nulls first)
             from endpoint_secrets k
             where k.endpoint_id = c.endpoint_id and (k.expires_at is null or k.expires_at > now())) as secrets
     from claimed c
     join started s on s.delivery_id = c.id
     join events ev on ev.id = c.event_id
     join endpoints e on e.id = c.endpoint_id
     join workspaces w on w.id = c.workspace_id`,
    [options.endpointIds, options.slots, options.leaseMs, options.workerId],
  );
  return claimed.map(toJob);
}

function toJob(row: ClaimedRow): DeliveryJob {
  return {
    deliveryId: row.id,
    workspaceId: row.workspace_id,
    plan: row.plan,
    endpointId: row.endpoint_id,
    target: toTarget(row),
    eventId: row.event_id,
    eventType: row.event_type,
    body: row.body,
    traceparent: row.traceparent,
    attemptNumber: row.attempt_count,
    attemptsLeft: row.attempts_left,
    trigger: row.next_trigger,
    dueAt: row.due_at,
    startedAt: row.started_at,
    sealedSecrets: row.secrets.map(({ id, ciphertext }) => ({
      id,
      ciphertext: Buffer.from(ciphertext, 'base64'),
    })),
    isWatched: row.is_watched,
  };
}

function toTarget(row: Pick<ClaimedRow, 'receiver' | 'external_url'>): DeliveryJob['target'] {
  if (row.receiver !== null) return { kind: 'receiver', receiver: row.receiver };
  if (row.external_url !== null) return { kind: 'external', url: row.external_url };
  throw new Error('An endpoint must have a receiver or a URL');
}

const STATUS_AFTER: Record<NextStep['step'], DeliveryStatus> = {
  done: 'succeeded',
  retry: 'pending',
  dead: 'dead',
};

export type Completion =
  | { recorded: true; attempt: LaneAttempt; breakerChanged: boolean }
  /** The lease ran out and the delivery moved on without this worker. The result is discarded. */
  | { recorded: false };

/** Stores the result of an attempt and decides what happens to the delivery and its endpoint. */
export function completeAttempt(
  pool: Pool,
  job: DeliveryJob,
  result: AttemptResult,
  log: AttemptLog,
): Promise<Completion> {
  const policy = DELIVERY_POLICIES[job.plan];
  const verdict = verdictOf(result);
  const next = nextStep(result, job.attemptsLeft);
  const statusCode = 'statusCode' in result ? result.statusCode : null;

  return inTransaction(pool, async (db) => {
    // Endpoint before delivery, the same order as a claim. A success for a
    // healthy endpoint finds no row here and so never waits for the lock.
    const endpoint = await firstRow<BreakerRow & { now: Date }>(
      db,
      `select ${BREAKER_COLUMNS}, clock_timestamp() as now from endpoints
       where id = $1 and ($2 or breaker_state <> 'closed' or consecutive_failures > 0)
       for no key update`,
      [job.endpointId, verdict === 'failure'],
    );

    const retryInMs =
      next.step === 'retry'
        ? retryDelayMs({
            failedAttempts: policy.maxAttempts - job.attemptsLeft,
            retry: policy.retry,
            retryAfterMs: next.retryAfterMs,
            random: Math.random(),
          })
        : null;
    const status = STATUS_AFTER[next.step];
    const stored = await firstRow<{ retry_at: Date | null }>(
      db,
      `with delivery as (
         update deliveries
         set status = $3,
             dead_reason = $4,
             lease_expires_at = null,
             next_trigger = case when $3 = 'pending' then 'retry' else next_trigger end,
             next_attempt_at = case when $5::int is null then next_attempt_at
                                    else clock_timestamp() + $5::int * interval '1 millisecond' end,
             finished_at = case when $3 = 'pending' then null else clock_timestamp() end
         where id = $1 and attempt_count = $2 and status = 'delivering'
         returning id, status, next_attempt_at
       )
       update attempts a
       set outcome = $6, status_code = $7, error = $8, duration_ms = $9, request_url = $10, request_headers = $11,
           response_headers = $12, response_body = $13, response_truncated = $14,
           retry_at = case when delivery.status = 'pending' then delivery.next_attempt_at end
       from delivery
       where a.delivery_id = delivery.id and a.number = $2
       returning a.retry_at`,
      [
        job.deliveryId,
        job.attemptNumber,
        status,
        next.step === 'dead' ? next.reason : null,
        retryInMs,
        result.outcome,
        statusCode,
        'error' in result ? result.error : null,
        log.durationMs,
        log.requestUrl,
        log.requestHeaders,
        log.responseHeaders,
        log.responseBody,
        log.responseTruncated,
      ],
    );
    if (stored === null) return { recorded: false };

    let breakerChanged = false;
    if (endpoint !== null) {
      const before = toBreaker(endpoint);
      const after = recordAttempt(before, verdict, endpoint.now, policy.breaker);
      if (after !== before) await saveBreaker(db, job.endpointId, after);
      breakerChanged = after.state !== before.state;
    }
    if (next.step === 'dead' && next.disableEndpoint) {
      await db.query(
        "update endpoints set enabled = false, disabled_reason = 'gone' where id = $1 and enabled",
        [job.endpointId],
      );
      breakerChanged = true;
    }
    return {
      recorded: true,
      breakerChanged,
      attempt: toLaneAttempt(job, {
        outcome: result.outcome,
        statusCode,
        durationMs: log.durationMs,
        retryAt: stored.retry_at,
        deliveryStatus: status,
      }),
    };
  });
}

export function toLaneAttempt(
  job: DeliveryJob,
  progress: {
    outcome: AttemptOutcome;
    statusCode: number | null;
    durationMs: number | null;
    retryAt: Date | null;
    deliveryStatus: DeliveryStatus;
  },
): LaneAttempt {
  return {
    deliveryId: job.deliveryId,
    endpointId: job.endpointId,
    eventType: job.eventType,
    number: job.attemptNumber,
    trigger: job.trigger,
    startedAt: job.startedAt.toISOString(),
    outcome: progress.outcome,
    statusCode: progress.statusCode,
    durationMs: progress.durationMs,
    retryAt: progress.retryAt?.toISOString() ?? null,
    deliveryStatus: progress.deliveryStatus,
  };
}

/**
 * Takes back deliveries whose worker disappeared. The lost attempt still counts:
 * otherwise a delivery that crashes its worker would be retried for ever.
 */
export async function reapExpiredLeases(
  pool: Pool,
): Promise<{ deliveryId: string; endpointId: string; workspaceId: string }[]> {
  return rows(
    pool,
    `with expired as (
       select id from deliveries where status = 'delivering' and lease_expires_at < now()
       limit 500 for update skip locked
     ), released as (
       update deliveries d
       set status = case when attempts_left > 0 then 'pending' else 'dead' end,
           dead_reason = case when attempts_left > 0 then null else 'exhausted' end,
           finished_at = case when attempts_left > 0 then null else now() end,
           lease_expires_at = null,
           next_trigger = 'retry',
           next_attempt_at = now()
       from expired where d.id = expired.id
       returning d.id, d.attempt_count
     )
     update attempts a
     set outcome = 'lost', error = 'The worker stopped before it stored a result, so the receiver may have accepted this request'
     from released r where a.delivery_id = r.id and a.number = r.attempt_count
     returning a.delivery_id as "deliveryId", a.endpoint_id as "endpointId", a.workspace_id as "workspaceId"`,
  );
}

export async function expireOldDeliveries(pool: Pool): Promise<number> {
  const reason: DeadReason = 'expired';
  const result = await pool.query(
    `update deliveries set status = 'dead', dead_reason = $1, finished_at = now()
     where id in (select id from deliveries where status = 'pending' and expires_at < now() limit 1000 for update skip locked)`,
    [reason],
  );
  return result.rowCount ?? 0;
}

export type ReplaySelection = { ids: string[] } | { allDead: true; endpointId: string | null };

/**
 * Queues finished deliveries again with a fresh retry budget. They keep their
 * webhook-id, so a receiver that already processed the event can recognise it.
 */
export async function replayDeliveries(
  pool: Pool,
  scope: { workspaceId: string; plan: Plan },
  selection: ReplaySelection,
): Promise<number> {
  const policy = DELIVERY_POLICIES[scope.plan];
  const byIds = 'ids' in selection;
  const result = await pool.query(
    `update deliveries
     set status = 'pending', dead_reason = null, finished_at = null, attempts_left = $2, next_trigger = 'replay',
         next_attempt_at = now(), expires_at = now() + $3 * interval '1 millisecond'
     where id in (
       select id from deliveries
       where workspace_id = $1 and ${
         byIds
           ? `id = any($4) and status in ('succeeded', 'dead')`
           : `status = 'dead' and ($4::text is null or endpoint_id = $4)`
       }
       limit 1000
       for update skip locked
     )`,
    [scope.workspaceId, policy.maxAttempts, policy.maxAgeMs, byIds ? selection.ids : selection.endpointId],
  );
  return result.rowCount ?? 0;
}
