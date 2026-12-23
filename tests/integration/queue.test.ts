import { DELIVERY_POLICIES, type AttemptResult } from '@hookline/core';
import {
  claimDeliveries,
  completeAttempt,
  reapExpiredLeases,
  replayDeliveries,
  type AttemptLog,
  type DeliveryJob,
  type Pool,
} from '@hookline/platform';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createEndpoint,
  createWorkspace,
  sendEvents,
  statusCounts,
  testPool,
  type TestWorkspace,
} from './support/fixtures.ts';

const SUCCESS: AttemptResult = { outcome: 'succeeded', statusCode: 200, retryAfterMs: null };
const FAILURE: AttemptResult = { outcome: 'http_error', statusCode: 500, retryAfterMs: null };
const LOG: AttemptLog = {
  durationMs: 1,
  requestUrl: '/',
  requestHeaders: {},
  responseHeaders: null,
  responseBody: null,
  responseTruncated: false,
};
const { breaker, maxInFlightPerEndpoint: MAX_IN_FLIGHT } = DELIVERY_POLICIES.standard;

const pool = testPool();
afterAll(() => pool.end());

let workspace: TestWorkspace;
beforeEach(async () => {
  // Claims look at every workspace, so leftovers of another test would be claimed too.
  await pool.query('delete from workspaces');
  workspace = await createWorkspace(pool);
});

const claim = (from: Pool = pool, capacity = 50, workerId = 'w1'): Promise<DeliveryJob[]> =>
  claimDeliveries(from, { workerId, capacity, leaseGraceMs: 1_000 });
const makeDue = (): Promise<unknown> =>
  pool.query("update deliveries set next_attempt_at = now() where status = 'pending'");
const only = (jobs: DeliveryJob[]): DeliveryJob => {
  expect(jobs).toHaveLength(1);
  return jobs[0] as DeliveryJob;
};

describe('claiming', () => {
  it('never hands one delivery to two workers', async () => {
    const endpoints = await Promise.all(
      Array.from({ length: 6 }, () => createEndpoint(pool, workspace.workspaceId)),
    );
    await sendEvents(pool, workspace, 40);
    const claimed: string[] = [];
    const drain = async (workerId: string): Promise<void> => {
      const own = testPool(4);
      let idle = 0;
      while (idle < 5) {
        const jobs = await claim(own, 7, workerId);
        idle = jobs.length === 0 ? idle + 1 : 0;
        claimed.push(...jobs.map((job) => job.deliveryId));
        await Promise.all(jobs.map((job) => completeAttempt(own, job, SUCCESS, LOG)));
        if (jobs.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await own.end();
    };
    await Promise.all(['w1', 'w2', 'w3', 'w4'].map(drain));
    expect(claimed).toHaveLength(40 * endpoints.length);
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(await statusCounts(pool, workspace.workspaceId)).toEqual({ succeeded: 240 });
  });

  it('keeps each endpoint within its limit, even for claims made at the same moment', async () => {
    await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 40);
    await Promise.all(Array.from({ length: 5 }, (_, i) => claim(pool, 20, `w${i}`)));
    expect((await statusCounts(pool, workspace.workspaceId))['delivering']).toBe(MAX_IN_FLIGHT);
    expect(await claim()).toEqual([]);
  });

  it('shares capacity, so a long backlog cannot keep another endpoint waiting', async () => {
    const busy = await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 30);
    const quiet = await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 1);
    const claimedFrom = (await claim(pool, 4)).map((job) => job.endpointId);
    expect(claimedFrom.filter((id) => id === quiet.id)).toHaveLength(1);
    expect(claimedFrom.filter((id) => id === busy.id).length).toBeGreaterThan(0);
  });
});

describe('leases', () => {
  const expireLeases = (): Promise<unknown> =>
    pool.query(
      "update deliveries set lease_expires_at = now() - interval '1 second' where status = 'delivering'",
    );

  it('gives an abandoned delivery to the next worker and keeps the lost attempt visible', async () => {
    await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 1);
    const lost = only(await claim());
    expect(await reapExpiredLeases(pool)).toEqual([]);
    await expireLeases();
    expect(await reapExpiredLeases(pool)).toHaveLength(1);
    const second = only(await claim(pool, 50, 'w2'));
    expect(second).toMatchObject({ deliveryId: lost.deliveryId, eventId: lost.eventId, attemptNumber: 2 });
    const attempts = await pool.query('select number, outcome, worker_id from attempts order by number');
    expect(attempts.rows).toEqual([
      { number: 1, outcome: 'lost', worker_id: 'w1' },
      { number: 2, outcome: 'in_flight', worker_id: 'w2' },
    ]);
  });

  it('discards the result of a worker that comes back after its lease', async () => {
    await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 1);
    const stale = only(await claim());
    await expireLeases();
    await reapExpiredLeases(pool);
    const current = only(await claim());
    expect(await completeAttempt(pool, stale, FAILURE, LOG)).toEqual({ recorded: false });
    expect(await completeAttempt(pool, current, SUCCESS, LOG)).toMatchObject({ recorded: true });
    expect(await completeAttempt(pool, stale, FAILURE, LOG)).toEqual({ recorded: false });
    expect(await statusCounts(pool, workspace.workspaceId)).toEqual({ succeeded: 1 });
  });

  it('discards a late result even before anybody has taken the delivery again', async () => {
    await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 1);
    const stale = only(await claim());
    await expireLeases();
    await reapExpiredLeases(pool);
    expect(await completeAttempt(pool, stale, SUCCESS, LOG)).toEqual({ recorded: false });
    expect(await statusCounts(pool, workspace.workspaceId)).toEqual({ pending: 1 });
  });

  it('stops retrying a delivery that keeps losing its worker', async () => {
    await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 1);
    for (let i = 0; i < DELIVERY_POLICIES.standard.maxAttempts; i += 1) {
      only(await claim());
      await expireLeases();
      await reapExpiredLeases(pool);
    }
    expect(await claim()).toEqual([]);
    expect(await statusCounts(pool, workspace.workspaceId)).toEqual({ dead: 1 });
  });
});

it('signs with the current secret first, then the ones that still overlap, and no expired one', async () => {
  const { id } = await createEndpoint(pool, workspace.workspaceId);
  await pool.query(
    `insert into endpoint_secrets (id, endpoint_id, ciphertext, expires_at)
     values ('sec_expired', $1, '', now() - interval '1 second'), ('sec_overlapping', $1, '', now() + interval '1 hour')`,
    [id],
  );
  await sendEvents(pool, workspace, 1);
  const ids = only(await claim()).sealedSecrets.map((secret) => secret.id);
  expect(ids).toEqual([expect.not.stringMatching(/sec_(expired|overlapping)/), 'sec_overlapping']);
});

describe('circuit breaker', () => {
  it('holds back a failing endpoint without spending its attempts, while others continue', async () => {
    const bad = await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 20);
    for (const job of await claim(pool, breaker.failureThreshold))
      await completeAttempt(pool, job, FAILURE, LOG);

    const good = await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 3);
    await makeDue();
    expect(new Set((await claim()).map((job) => job.endpointId))).toEqual(new Set([good.id]));

    const held = await pool.query(
      'select count(*)::int as count from deliveries where endpoint_id = $1 and attempt_count = 0',
      [bad.id],
    );
    expect(held.rows[0]).toEqual({ count: 23 - breaker.failureThreshold });
  });

  it('sends one probe after the cool-down and opens the way again when it succeeds', async () => {
    const endpoint = await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 20);
    for (const job of await claim(pool, breaker.failureThreshold))
      await completeAttempt(pool, job, FAILURE, LOG);
    await pool.query("update endpoints set open_until = now() - interval '1 second' where id = $1", [
      endpoint.id,
    ]);

    const probe = only(await claim());
    expect(await claim()).toEqual([]);
    expect(await completeAttempt(pool, probe, SUCCESS, LOG)).toMatchObject({ breakerChanged: true });
    expect((await claim()).length).toBe(MAX_IN_FLIGHT);
  });

  it('switches an endpoint off after 410 Gone', async () => {
    await createEndpoint(pool, workspace.workspaceId);
    await sendEvents(pool, workspace, 2);
    const [first] = await claim(pool, 1);
    if (first === undefined) throw new Error('Nothing claimed');
    await completeAttempt(pool, first, { ...FAILURE, outcome: 'http_error', statusCode: 410 }, LOG);
    expect(await claim()).toEqual([]);
    const { rows } = await pool.query('select enabled, disabled_reason from endpoints');
    expect(rows).toEqual([{ enabled: false, disabled_reason: 'gone' }]);
  });
});

describe('replay', () => {
  it('queues finished deliveries again with the same event and a fresh budget', async () => {
    await createEndpoint(pool, workspace.workspaceId);
    const [eventId] = await sendEvents(pool, workspace, 1);
    const job = only(await claim());
    expect(await replayDeliveries(pool, workspace, { ids: [job.deliveryId] })).toBe(0);
    await completeAttempt(pool, job, SUCCESS, LOG);
    expect(await replayDeliveries(pool, workspace, { ids: [job.deliveryId] })).toBe(1);
    expect(only(await claim())).toMatchObject({
      eventId,
      attemptNumber: 2,
      trigger: 'replay',
      attemptsLeft: DELIVERY_POLICIES.standard.maxAttempts - 1,
    });
  });
});

it('stores the whole life of a delivery that never succeeds', async () => {
  await createEndpoint(pool, workspace.workspaceId);
  await sendEvents(pool, workspace, 1);
  for (let i = 0; i < DELIVERY_POLICIES.standard.maxAttempts; i += 1) {
    await makeDue();
    await pool.query(
      "update endpoints set open_until = now() - interval '1 second' where breaker_state = 'open'",
    );
    await completeAttempt(pool, only(await claim()), FAILURE, LOG);
  }
  const { rows } = await pool.query(
    'select status, dead_reason, attempt_count, attempts_left from deliveries',
  );
  expect(rows).toEqual([{ status: 'dead', dead_reason: 'exhausted', attempt_count: 10, attempts_left: 0 }]);
  const last = await pool.query('select retry_at from attempts order by number desc limit 1');
  expect(last.rows).toEqual([{ retry_at: null }]);
});
