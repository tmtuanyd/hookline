import 'reflect-metadata';
import { startTelemetry } from '@hookline/platform';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readWorkerConfig } from '../../apps/worker/dist/config.js';
import { WorkerModule } from '../../apps/worker/dist/worker.module.js';
import { startApi } from './support/api.ts';
import {
  createEndpoint,
  createWorkspace,
  statusCounts,
  testPool,
  waitFor,
  workerEnv,
} from './support/fixtures.ts';
import { RECEIVER_URL, TestReceiver } from './support/receiver.ts';

const exporter = new InMemorySpanExporter();
const pool = testPool();
let telemetry: { stop: () => Promise<void> };
let api: NestFastifyApplication;
let worker: INestApplicationContext;
let receiver: TestReceiver;

beforeAll(async () => {
  telemetry = startTelemetry({
    service: 'test',
    exportSpans: false,
    processors: [new SimpleSpanProcessor({ exporter })],
  });
  receiver = await TestReceiver.start();
  api = await startApi();
  const config = readWorkerConfig(workerEnv({ RECEIVER_BASE_URL: RECEIVER_URL, LOG_LEVEL: 'silent' }));
  worker = await NestFactory.createApplicationContext(WorkerModule.register(config), { logger: false });
});
afterAll(async () => {
  await worker.close();
  await api.close();
  await receiver.stop();
  await telemetry.stop();
  await pool.end();
});

it('continues one trace from the API request through the queue to every attempt', async () => {
  await pool.query('delete from workspaces');
  const workspace = await createWorkspace(pool, 'demo');
  await createEndpoint(pool, workspace.workspaceId);
  let requests = 0;
  receiver.handler = (_, response) => {
    requests += 1;
    response.writeHead(requests === 1 ? 503 : 200).end();
  };

  const callerTraceId = '0af7651916cd43dd8448eb211c80319c';
  await api.inject({
    method: 'POST',
    url: '/v1/events',
    headers: {
      authorization: `Bearer ${workspace.apiKey}`,
      traceparent: `00-${callerTraceId}-b7ad6b7169203331-01`,
    },
    payload: { type: 'order.created', data: {} },
  });
  await waitFor(
    'the retry',
    async () => (await statusCounts(pool, workspace.workspaceId))['succeeded'] === 1,
  );

  const spans = exporter.getFinishedSpans().filter((span) => span.spanContext().traceId === callerTraceId);
  expect(spans.map((span) => span.name).sort()).toEqual([
    'POST /v1/events',
    'POST webhook',
    'POST webhook',
    'delivery.attempt',
    'delivery.attempt',
    'queue.wait',
    'queue.wait',
  ]);
  const request = spans.find((span) => span.name === 'POST /v1/events');
  for (const attempt of spans.filter((span) => span.name === 'delivery.attempt')) {
    expect(attempt.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
  }
  // The id shown in the dashboard is the one in the tracing system.
  const stored = await pool.query<{ trace_id: string }>('select distinct trace_id from attempts');
  expect(stored.rows).toEqual([{ trace_id: callerTraceId }]);
});
