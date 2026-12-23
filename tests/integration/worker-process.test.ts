import { verify } from '@hookline/sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createEndpoint,
  createWorkspace,
  sendEvents,
  statusCounts,
  testPool,
  waitFor,
  workerEnv,
  type TestWorkspace,
} from './support/fixtures.ts';
import { RECEIVER_URL, TestReceiver } from './support/receiver.ts';
import { WorkerProcess } from './support/worker-process.ts';

/** Real worker processes against a real HTTP server, stopped the hard way and the polite way. */

const pool = testPool();
let receiver: TestReceiver;
let workspace: TestWorkspace;
const workers: WorkerProcess[] = [];

async function startWorker(env: Record<string, string> = {}): Promise<WorkerProcess> {
  const worker = await WorkerProcess.start(workerEnv({ RECEIVER_BASE_URL: RECEIVER_URL, ...env }));
  workers.push(worker);
  return worker;
}

beforeAll(async () => {
  receiver = await TestReceiver.start();
});
beforeEach(async () => {
  receiver.reset();
  await pool.query('delete from workspaces');
  // The demo plan has the short timeout, so a lease runs out in seconds.
  workspace = await createWorkspace(pool, 'demo');
});
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.kill()));
});
afterAll(async () => {
  await receiver.stop();
  await pool.end();
});

const attemptsOf = async (): Promise<{ number: number; outcome: string }[]> =>
  (
    await pool.query<{ number: number; outcome: string }>(
      'select number, outcome from attempts order by number',
    )
  ).rows;

describe('a worker that is killed during a delivery', () => {
  it('loses nothing: another worker sends the event again with the same webhook-id', async () => {
    const endpoint = await createEndpoint(pool, workspace.workspaceId);
    // The receiver has the request, and the worker dies before it hears the answer.
    receiver.handler = () => {};
    const first = await startWorker();
    const [eventId] = await sendEvents(pool, workspace, 1);
    await waitFor('the first request', () => receiver.requestsFor(endpoint.id).length === 1);
    await first.kill();
    expect(await statusCounts(pool, workspace.workspaceId)).toEqual({ delivering: 1 });

    receiver.handler = (_, response) => response.writeHead(200).end();
    await startWorker();
    await waitFor(
      'the second attempt',
      async () => (await statusCounts(pool, workspace.workspaceId))['succeeded'] === 1,
    );

    const requests = receiver.requestsFor(endpoint.id);
    expect(requests.map((request) => request.headers['webhook-id'])).toEqual([eventId, eventId]);
    expect(requests[0]?.body).toBe(requests[1]?.body);
    for (const { headers, body } of requests) await verify({ headers, body, secret: endpoint.secret });
    expect(await attemptsOf()).toEqual([
      { number: 1, outcome: 'lost' },
      { number: 2, outcome: 'succeeded' },
    ]);
  });
});

describe('a worker that is asked to stop', () => {
  it('finishes the request in progress, takes no new work and exits cleanly', async () => {
    const endpoint = await createEndpoint(pool, workspace.workspaceId);
    receiver.handler = (_, response) => void setTimeout(() => response.writeHead(200).end(), 1_000);
    const worker = await startWorker();
    await sendEvents(pool, workspace, 1);
    await waitFor('the request', () => receiver.requestsFor(endpoint.id).length === 1);

    const exit = worker.terminate();
    await sendEvents(pool, workspace, 3);
    expect(await exit).toBe(0);
    expect(receiver.requestsFor(endpoint.id)).toHaveLength(1);
    expect(await statusCounts(pool, workspace.workspaceId)).toEqual({ succeeded: 1, pending: 3 });
    expect(await attemptsOf()).toEqual([{ number: 1, outcome: 'succeeded' }]);
  });

  it('gives up waiting after the grace period and leaves the rest to its lease', async () => {
    const endpoint = await createEndpoint(pool, workspace.workspaceId);
    receiver.handler = () => {};
    const worker = await startWorker({ SHUTDOWN_GRACE_MS: '200' });
    await sendEvents(pool, workspace, 1);
    await waitFor('the request', () => receiver.requestsFor(endpoint.id).length === 1);
    const startedAt = Date.now();
    expect(await worker.terminate()).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(2_500);
    // Not reported as failed: nobody knows whether the receiver accepted it.
    expect(await attemptsOf()).toEqual([{ number: 1, outcome: 'in_flight' }]);
  });
});

it('two workers send every event once when nothing fails', async () => {
  const endpoints = await Promise.all(
    Array.from({ length: 4 }, () => createEndpoint(pool, workspace.workspaceId)),
  );
  receiver.handler = (_, response) => void setTimeout(() => response.writeHead(200).end(), 20);
  // The endpoints allow 20 requests at once. A worker with room for all of them could keep winning
  // every slot, so each gets room for half: then neither can finish the work alone.
  const pair = await Promise.all([1, 2].map(() => startWorker({ WORKER_CONCURRENCY: '10' })));
  await sendEvents(pool, workspace, 100);
  await waitFor(
    'all deliveries',
    async () => (await statusCounts(pool, workspace.workspaceId))['succeeded'] === 400,
  );

  for (const endpoint of endpoints) {
    const ids = receiver.requestsFor(endpoint.id).map((request) => request.headers['webhook-id']);
    expect(ids).toHaveLength(100);
    expect(new Set(ids).size).toBe(100);
  }
  // Both took part, or this would prove nothing about competition.
  for (const worker of pair) {
    expect(worker.logs.filter((line) => line.includes('attempt finished')).length).toBeGreaterThan(0);
  }
});

it('a receiver that hangs does not slow down the others', async () => {
  const hanging = await createEndpoint(pool, workspace.workspaceId);
  const healthy = await createEndpoint(pool, workspace.workspaceId);
  receiver.handler = (request, response) => {
    if (request.path.endsWith(healthy.id)) response.writeHead(200).end();
  };
  await startWorker({ WORKER_CONCURRENCY: '8' });
  const startedAt = Date.now();
  await sendEvents(pool, workspace, 60);
  await waitFor('the healthy endpoint', () => receiver.requestsFor(healthy.id).length === 60);
  // Far below the 4 s timeout that every request to the other endpoint runs into.
  expect(Date.now() - startedAt).toBeLessThan(3_000);
  expect(receiver.requestsFor(hanging.id).length).toBeLessThanOrEqual(5);
});

it('calls no external address while the operator has not allowed it', async () => {
  // Stored earlier, for example before the operator switched external endpoints off.
  const { id } = await createEndpoint(pool, workspace.workspaceId);
  await pool.query(
    "update endpoints set receiver = null, external_url = 'https://127.0.0.1/' where id = $1",
    [id],
  );
  await startWorker();
  await sendEvents(pool, workspace, 1);
  await waitFor('the refusal', async () => (await statusCounts(pool, workspace.workspaceId))['dead'] === 1);
  const { rows } = await pool.query('select outcome, error from attempts');
  expect(rows).toEqual([{ outcome: 'blocked', error: 'External endpoints are switched off on this server' }]);
});
