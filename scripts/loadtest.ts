import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { arch, cpus, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { createPool, hashToken, migrate, newId, newToken, SecretBox, type Pool } from '@hookline/platform';
import { generateSecret } from '@hookline/sdk';
import { ensureLocalPostgres } from './local-postgres.ts';

/**
 * Measures three things on this machine: how fast the API accepts events, how
 * long an event takes to reach its receiver under a steady load, and how fast
 * one, two and four workers empty a backlog.
 *
 * Everything runs on one computer over loopback, with a receiver that answers
 * at once. The numbers are the ceiling of Hookline's own work, not a forecast
 * for a network.
 */
const API = 'http://127.0.0.1:4117';
const RECEIVER_PORT = 4107;
const root = resolve(import.meta.dirname, '..');
const postgres = await ensureLocalPostgres('hookline_load');
const key = randomBytes(32);
const env = {
  ...process.env,
  DATABASE_URL: postgres.url,
  ENCRYPTION_KEY: key.toString('base64'),
  RECEIVER_BASE_URL: `http://127.0.0.1:${RECEIVER_PORT}`,
  LOG_LEVEL: 'error',
};
const pool = createPool({ url: postgres.url, max: 4, applicationName: 'loadtest' });

/** Milliseconds from the moment the API accepted an event to the moment its receiver got it. */
let latencies: number[] = [];
let received = 0;
const receiver = createServer((request, response) => {
  let body = '';
  request.setEncoding('utf8');
  request.on('data', (chunk: string) => (body += chunk));
  request.on('end', () => {
    received += 1;
    const { timestamp } = JSON.parse(body) as { timestamp: string };
    latencies.push(Date.now() - Date.parse(timestamp));
    response.writeHead(204).end();
  });
}).listen(RECEIVER_PORT, '127.0.0.1');

const children: ChildProcess[] = [];
function start(entry: string): ChildProcess {
  const child = spawn(process.execPath, [entry], { cwd: root, env, stdio: 'inherit' });
  children.push(child);
  return child;
}
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  await exited;
}

function percentiles(values: number[]): { p50: number; p95: number; p99: number; max: number } {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (rank: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * rank))] ?? 0;
  const round = (ms: number): number => Math.round(ms * 10) / 10;
  return { p50: round(at(0.5)), p95: round(at(0.95)), p99: round(at(0.99)), max: round(at(1)) };
}

async function createWorkspace(db: Pool, endpoints: number): Promise<{ id: string; apiKey: string }> {
  const id = newId('ws');
  const apiKey = newToken('hk_');
  const box = new SecretBox(key);
  await db.query("insert into workspaces (id, name, plan) values ($1, 'Load test', 'standard')", [id]);
  await db.query(
    "insert into api_keys (id, workspace_id, name, prefix, key_hash) values ($1, $2, 'load', 'hk_', $3)",
    [newId('key'), id, hashToken(apiKey)],
  );
  for (let i = 0; i < endpoints; i += 1) {
    const endpointId = newId('ep');
    await db.query(
      "insert into endpoints (id, workspace_id, name, receiver) values ($1, $2, $1, 'healthy')",
      [endpointId, id],
    );
    await db.query('insert into endpoint_secrets (id, endpoint_id, ciphertext) values ($1, $2, $3)', [
      newId('sec'),
      endpointId,
      box.seal(generateSecret(), endpointId),
    ]);
  }
  return { id, apiKey };
}

async function sendEvent(apiKey: string): Promise<number> {
  const startedAt = performance.now();
  const response = await fetch(`${API}/v1/events`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      type: 'invoice.paid',
      data: { invoiceId: 'inv_1042', amount: 12_900, currency: 'usd' },
    }),
  });
  await response.arrayBuffer();
  if (response.status !== 201 && response.status !== 202)
    throw new Error(`The API answered ${response.status}`);
  return performance.now() - startedAt;
}

async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((next) => setTimeout(next, 5));
}

async function reset(): Promise<void> {
  await pool.query('truncate workspaces cascade');
  latencies = [];
  received = 0;
}

try {
  await pool.query('drop schema public cascade; create schema public');
  await migrate(pool);
  console.log(
    `${cpus()[0]?.model ?? arch()}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GB, Node ${process.versions.node}, ` +
      (await pool.query<{ server_version: string }>('show server_version')).rows
        .map((row) => `Postgres ${row.server_version}`)
        .join(''),
  );
  start('apps/api/dist/main.js');
  for (;;) {
    if (
      await fetch(`${API}/readyz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((next) => setTimeout(next, 100));
  }

  // 1. Accepting: 16 clients send as fast as they can, nobody delivers.
  {
    const { apiKey } = await createWorkspace(pool, 1);
    for (let i = 0; i < 200; i += 1) await sendEvent(apiKey);
    const times: number[] = [];
    const endAt = performance.now() + 8_000;
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        while (performance.now() < endAt) times.push(await sendEvent(apiKey));
      }),
    );
    console.log('accept', { eventsPerSecond: Math.round(times.length / 8), ms: percentiles(times) });
  }

  // 2. Steady load: 200 events a second to two endpoints each, one worker.
  {
    await reset();
    const { apiKey } = await createWorkspace(pool, 2);
    const worker = start('apps/worker/dist/main.js');
    await new Promise((next) => setTimeout(next, 1_500));
    const RATE = 200;
    const SECONDS = 20;
    const sent: Promise<number>[] = [];
    const startedAt = performance.now();
    for (let i = 0; i < RATE * SECONDS; i += 1) {
      const wait = startedAt + (i * 1_000) / RATE - performance.now();
      if (wait > 0) await new Promise((next) => setTimeout(next, wait));
      sent.push(sendEvent(apiKey));
    }
    await Promise.all(sent);
    await until(() => received >= RATE * SECONDS * 2);
    console.log('steady', { deliveries: received, acceptedToReceivedMs: percentiles(latencies) });
    await stop(worker);
  }

  // 3. Backlog: 20,000 deliveries over 40 endpoints are waiting when the workers start.
  for (const workers of [1, 2, 4]) {
    await reset();
    const { id } = await createWorkspace(pool, 40);
    await pool.query(
      `with new as (
         insert into events (id, workspace_id, type, body)
         select 'evt_' || i, $1, 'invoice.paid', json_build_object('type', 'invoice.paid', 'timestamp', now(), 'data', '{}'::json)::text
         from generate_series(1, 500) i returning id
       )
       insert into deliveries (id, workspace_id, event_id, endpoint_id, attempts_left, expires_at)
       select 'dlv_' || new.id || e.id, $1, new.id, e.id, 10, now() + interval '1 hour' from new cross join endpoints e`,
      [id],
    );
    await pool.query('vacuum analyze deliveries, events, attempts');
    const running = Array.from({ length: workers }, () => start('apps/worker/dist/main.js'));
    // Counted from the first request, so the start of the processes is left out.
    await until(() => received > 0);
    const startedAt = performance.now();
    await until(() => received >= 20_000);
    const seconds = (performance.now() - startedAt) / 1_000;
    await Promise.all(running.map(stop));
    const { rows } = await pool.query<{ count: number }>(
      "select count(*)::int as count from deliveries where status = 'succeeded'",
    );
    console.log('backlog', {
      workers,
      deliveriesPerSecond: Math.round(20_000 / seconds),
      requests: received,
      stored: rows[0]?.count,
    });
  }
} finally {
  await Promise.all(children.map(stop));
  receiver.close();
  await pool.end();
  await postgres.stop();
}
