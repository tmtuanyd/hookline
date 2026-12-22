import {
  deliveryDetailSchema,
  deliveryPageSchema,
  endpointListSchema,
  workspaceSchema,
} from '@hookline/core';
import { Hookline } from '@hookline/sdk';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startApi } from './support/api.ts';
import { testPool, waitFor, workerEnv } from './support/fixtures.ts';
import { WorkerProcess } from './support/worker-process.ts';

/** The path of a visitor: open a demo, send an event with the SDK, rotate a secret, replay. */

const API_URL = 'http://127.0.0.1:4117';
const pool = testPool();
let app: NestFastifyApplication;
let worker: WorkerProcess;

beforeAll(async () => {
  await pool.query('delete from workspaces');
  app = await startApi();
  await app.listen(4117, '127.0.0.1');
  worker = await WorkerProcess.start(workerEnv({ RECEIVER_BASE_URL: API_URL }));
});
afterAll(async () => {
  await worker.kill();
  await app.close();
  await pool.end();
});

it('delivers to the built-in receivers through a secret rotation', async () => {
  const demo = await fetch(`${API_URL}/api/demo`, { method: 'POST' });
  expect(demo.status).toBe(201);
  const setCookie = demo.headers.get('set-cookie') ?? '';
  expect(setCookie).toMatch(/HttpOnly/);
  expect(setCookie).toMatch(/SameSite=Lax/);
  expect(workspaceSchema.parse(await demo.json())).toMatchObject({ plan: 'demo', trafficEnabled: true });
  const cookie = setCookie.split(';')[0] ?? '';

  const call = async (method: string, path: string, body?: object): Promise<unknown> => {
    const response = await fetch(`${API_URL}${path}`, {
      method,
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  };

  const { endpoints } = endpointListSchema.parse(await call('GET', '/api/endpoints'));
  expect(endpoints.map((endpoint) => endpoint.receiver)).toEqual([
    'healthy',
    'flaky',
    'recovering',
    'slow',
    'failing',
    'timeout',
  ]);
  const healthy = endpoints[0]?.id ?? '';
  await call('PATCH', '/api/workspace', { trafficEnabled: false });
  const { key } = (await call('POST', '/api/api-keys', { name: 'SDK' })) as { key: string };
  const hookline = new Hookline({ apiKey: key, baseUrl: API_URL });

  const deliverToHealthy = async () => {
    const sent = await hookline.events.send({ type: 'refund.created', data: { refundId: 're_1' } });
    // Only the ledger subscribes to every type.
    expect(sent.deliveries.map((delivery) => delivery.endpointId)).toEqual([healthy]);
    const id = sent.deliveries[0]?.id ?? '';
    await waitFor(
      'the delivery',
      async () => (await hookline.events.get(sent.id)).deliveries[0]?.status === 'succeeded',
    );
    return deliveryDetailSchema.parse(await call('GET', `/api/deliveries/${id}`));
  };

  const before = await deliverToHealthy();
  const signature = (detail: typeof before): string[] =>
    detail.attempts.at(-1)?.requestHeaders?.['webhook-signature']?.split(' ') ?? [];
  expect(signature(before)).toHaveLength(1);
  expect(before.receiverLog).toEqual({ requestsAccepted: 1, timesProcessed: 1 });

  // During the overlap the receiver still checks with the old secret, and it still passes.
  await call('POST', `/api/endpoints/${healthy}/rotate-secret`, { overlapSeconds: 3600 });
  expect(signature(await deliverToHealthy())).toHaveLength(2);
  // Without an overlap only the newest secret remains.
  await call('POST', `/api/endpoints/${healthy}/rotate-secret`, { overlapSeconds: 0 });
  const { secrets } = (await call('GET', `/api/endpoints/${healthy}/secrets`)) as {
    secrets: { secret: string }[];
  };
  expect(secrets).toHaveLength(2);

  await hookline.deliveries.replay(before.id);
  const replayed = await waitFor('the replay', async () => {
    const detail = deliveryDetailSchema.parse(await call('GET', `/api/deliveries/${before.id}`));
    return detail.attempts.length === 2 && detail.status === 'succeeded' ? detail : null;
  });
  expect(replayed.attempts[1]).toMatchObject({
    trigger: 'replay',
    responseBody: '{"received":true,"duplicate":true}',
  });
  expect(replayed.receiverLog).toEqual({ requestsAccepted: 2, timesProcessed: 1 });

  const pages: string[] = [];
  for (let cursor: string | null = ''; cursor !== null;) {
    const query: string = cursor === '' ? '' : `&cursor=${cursor}`;
    const page = deliveryPageSchema.parse(await call('GET', `/api/deliveries?limit=100${query}`));
    pages.push(...page.deliveries.map((delivery) => delivery.id));
    cursor = page.nextCursor;
  }
  expect(new Set(pages).size).toBe(pages.length);
  expect(pages).toEqual([...pages].sort().reverse());

  await call('DELETE', '/api/workspace');
  await expect(call('GET', '/api/workspace')).rejects.toThrow('401');
});

it('answers a request with a wrong signature with 401', async () => {
  const demo = await fetch(`${API_URL}/api/demo`, { method: 'POST' });
  const cookie = (demo.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const list = await fetch(`${API_URL}/api/endpoints`, { headers: { cookie } });
  const [endpoint] = endpointListSchema.parse(await list.json()).endpoints;
  const forged = await fetch(`${API_URL}/receivers/${endpoint?.id}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': 'evt_1',
      'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
      'webhook-signature': 'v1,AAAA',
    },
    body: '{}',
  });
  expect(forged.status).toBe(401);
});
