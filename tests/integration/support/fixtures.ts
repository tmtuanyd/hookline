import { createHash } from 'node:crypto';
import type { Plan, ReceiverBehaviour } from '@hookline/core';
import {
  createPool,
  hashToken,
  ingestEvent,
  newId,
  newToken,
  SecretBox,
  type Pool,
} from '@hookline/platform';
import { generateSecret } from '@hookline/sdk';
import { inject } from 'vitest';

export const TEST_KEY = createHash('sha256').update('test').digest();

export function testPool(max = 5): Pool {
  return createPool({ url: inject('databaseUrl'), max, applicationName: 'test' });
}

export type TestWorkspace = { workspaceId: string; plan: Plan; cookie: string; apiKey: string };

export async function createWorkspace(pool: Pool, plan: Plan = 'standard'): Promise<TestWorkspace> {
  const workspaceId = newId('ws');
  const session = newToken('');
  const apiKey = newToken('hk_');
  await pool.query('insert into workspaces (id, name, plan, session_hash) values ($1, $2, $3, $4)', [
    workspaceId,
    'Test',
    plan,
    hashToken(session),
  ]);
  await pool.query(
    'insert into api_keys (id, workspace_id, name, prefix, key_hash) values ($1, $2, $3, $4, $5)',
    [newId('key'), workspaceId, 'Test', apiKey.slice(0, 9), hashToken(apiKey)],
  );
  return { workspaceId, plan, cookie: `hookline_session=${session}`, apiKey };
}

export async function createEndpoint(
  pool: Pool,
  workspaceId: string,
  receiver: ReceiverBehaviour = 'healthy',
): Promise<{ id: string; secret: string }> {
  const id = newId('ep');
  const secret = generateSecret();
  await pool.query('insert into endpoints (id, workspace_id, name, receiver) values ($1, $2, $1, $3)', [
    id,
    workspaceId,
    receiver,
  ]);
  await pool.query('insert into endpoint_secrets (id, endpoint_id, ciphertext) values ($1, $2, $3)', [
    newId('sec'),
    id,
    new SecretBox(TEST_KEY).seal(secret, id),
  ]);
  return { id, secret };
}

export async function sendEvents(pool: Pool, workspace: TestWorkspace, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const result = await ingestEvent(pool, {
      workspaceId: workspace.workspaceId,
      plan: workspace.plan,
      type: 'order.created',
      data: { i },
      idempotencyKey: null,
      simulated: false,
    });
    if (!('eventId' in result)) throw new Error(result.status);
    ids.push(result.eventId);
  }
  return ids;
}

export async function waitFor<Value>(
  what: string,
  read: () => Promise<Value | null | false> | Value | null | false,
  timeoutMs = 15_000,
): Promise<Value> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export async function statusCounts(pool: Pool, workspaceId: string): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ status: string; count: number }>(
    'select status, count(*)::int as count from deliveries where workspace_id = $1 group by status',
    [workspaceId],
  );
  return Object.fromEntries(rows.map((row) => [row.status, row.count]));
}

export function workerEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    DATABASE_URL: inject('databaseUrl'),
    ENCRYPTION_KEY: TEST_KEY.toString('base64'),
    WORKER_POLL_MS: '50',
    LEASE_GRACE_MS: '500',
    ...overrides,
  };
}
