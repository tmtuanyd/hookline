import { DELIVERY_POLICIES, liveMessageSchema, type LiveMessage } from '@hookline/core';
import { claimDeliveries, completeAttempt } from '@hookline/platform';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { startApi } from './support/api.ts';
import {
  createEndpoint,
  createWorkspace,
  sendEvents,
  testPool,
  waitFor,
  type TestWorkspace,
} from './support/fixtures.ts';

const API_PORT = 4117;
const pool = testPool();
let app: NestFastifyApplication;
let workspace: TestWorkspace;

beforeAll(async () => {
  app = await startApi();
  await app.listen(API_PORT, '127.0.0.1');
});
beforeEach(async () => {
  await pool.query('delete from workspaces');
  workspace = await createWorkspace(pool);
  await createEndpoint(pool, workspace.workspaceId);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

type Received = { id: string; message: LiveMessage };

async function openStream(
  cookie: string,
  lastEventId?: string,
): Promise<{ received: Received[]; close: () => void }> {
  const abort = new AbortController();
  const response = await fetch(`http://127.0.0.1:${API_PORT}/api/live`, {
    headers: { cookie, ...(lastEventId === undefined ? {} : { 'last-event-id': lastEventId }) },
    signal: abort.signal,
  });
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const received: Received[] = [];
  const read = async (): Promise<void> => {
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const id = /^id: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (id !== undefined && data !== undefined)
          received.push({ id, message: liveMessageSchema.parse(JSON.parse(data)) });
      }
    }
  };
  read().catch(() => {});
  await waitFor('the first message', () => received.length > 0);
  return { received, close: () => abort.abort() };
}

/** Delivers one event without a worker process, and so without any live message. */
async function deliverSilently(): Promise<string> {
  await sendEvents(pool, workspace, 1);
  const [job] = await claimDeliveries(pool, { workerId: 'w', capacity: 1, leaseGraceMs: 10_000 });
  if (job === undefined) throw new Error('Nothing claimed');
  await completeAttempt(
    pool,
    job,
    { outcome: 'succeeded', statusCode: 200, retryAfterMs: null },
    {
      durationMs: 5,
      requestUrl: '/',
      requestHeaders: {},
      responseHeaders: null,
      responseBody: null,
      responseTruncated: false,
    },
  );
  return job.deliveryId;
}

const deliveriesIn = (received: Received[]): string[] =>
  received.flatMap(({ message }) =>
    message.kind === 'attempts' ? message.attempts.map((attempt) => attempt.deliveryId) : [],
  );

it('sends what happened while the browser was disconnected', async () => {
  const first = await openStream(workspace.cookie);
  const lastId = first.received.at(-1)?.id ?? '';
  first.close();
  const missed = await deliverSilently();

  const second = await openStream(workspace.cookie, lastId);
  await waitFor('the missed attempt', () => deliveriesIn(second.received).includes(missed));
  second.close();
});

it('tells a browser that was away for long to start over', async () => {
  const stream = await openStream(workspace.cookie, String(Date.now() - 60 * 60_000));
  await waitFor('the reset', () => stream.received.some(({ message }) => message.kind === 'reset'));
  stream.close();
});

it('tells every browser to start over when the API itself missed messages', async () => {
  const stream = await openStream(workspace.cookie);
  await pool.query(
    "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'hookline-listen'",
  );
  await waitFor('the reset', () => stream.received.some(({ message }) => message.kind === 'reset'));
  stream.close();
});

it('sends a workspace only its own changes', async () => {
  const other = await createWorkspace(pool);
  const [own, foreign] = [await openStream(workspace.cookie), await openStream(other.cookie)];
  const attempt = {
    number: 1,
    trigger: 'first',
    outcome: 'succeeded',
    statusCode: 200,
    startedAt: new Date().toISOString(),
    durationMs: 1,
    retryAt: null,
    deliveryId: 'dlv_1',
    endpointId: 'ep_1',
    eventType: 'a.b',
    deliveryStatus: 'succeeded',
  };
  const notice = { workspaceId: workspace.workspaceId, attempts: [attempt], changedEndpointId: 'ep_1' };
  await pool.query("select pg_notify('hookline_live', $1)", [JSON.stringify(notice)]);
  await waitFor('the message', () => deliveriesIn(own.received).includes('dlv_1'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(foreign.received.every(({ message }) => message.kind === 'time')).toBe(true);
  own.close();
  foreign.close();
});

it('looks back far enough to catch the longest possible attempt', () => {
  // LiveService scans 30 s of attempts before the gap. A longer timeout would need a longer scan.
  for (const policy of Object.values(DELIVERY_POLICIES)) expect(policy.timeoutMs).toBeLessThan(30_000);
});
