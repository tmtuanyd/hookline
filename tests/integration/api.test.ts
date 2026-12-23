import { apiErrorSchema, eventReceiptSchema } from '@hookline/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createOpenApiDocument } from '../../apps/api/dist/openapi.js';
import { startApi } from './support/api.ts';
import { createEndpoint, createWorkspace, testPool, type TestWorkspace } from './support/fixtures.ts';

const pool = testPool();
let app: NestFastifyApplication;
let workspace: TestWorkspace;

beforeAll(async () => {
  app = await startApi();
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

const send = (payload: object, headers: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url: '/v1/events',
    headers: { authorization: `Bearer ${workspace.apiKey}`, ...headers },
    payload,
  });
const event = { type: 'invoice.paid', data: { invoiceId: 'inv_1' } };
const errorCode = (body: string): string => apiErrorSchema.parse(JSON.parse(body)).error.code;
const countOf = async (table: 'events' | 'deliveries'): Promise<number> =>
  (await pool.query<{ count: number }>(`select count(*)::int as count from ${table}`)).rows[0]?.count ?? -1;

describe('duplicate events', () => {
  it('creates one event for twenty simultaneous requests with one key', async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => send(event, { 'idempotency-key': 'order-1' })),
    );
    expect(responses.map((response) => response.statusCode)).toEqual(Array.from({ length: 20 }, () => 202));
    const ids = responses.map((response) => eventReceiptSchema.parse(response.json()).id);
    expect(new Set(ids).size).toBe(1);
    expect(responses.filter((response) => response.headers['idempotency-replayed'] === 'true')).toHaveLength(
      19,
    );
    expect(await countOf('events')).toBe(1);
    expect(await countOf('deliveries')).toBe(1);
  });

  it('refuses a key that was used for another event', async () => {
    await send(event, { 'idempotency-key': 'order-1' });
    const response = await send({ ...event, data: { invoiceId: 'inv_2' } }, { 'idempotency-key': 'order-1' });
    expect(response.statusCode).toBe(422);
    expect(errorCode(response.body)).toBe('idempotency_conflict');
  });

  it('keeps the keys of two workspaces apart', async () => {
    const other = await createWorkspace(pool);
    await send(event, { 'idempotency-key': 'same' });
    const response = await send(
      { ...event, data: {} },
      { 'idempotency-key': 'same', authorization: `Bearer ${other.apiKey}` },
    );
    expect(response.statusCode).toBe(202);
    expect(await countOf('events')).toBe(2);
  });

  it('treats requests without a key as different events', async () => {
    await Promise.all([send(event), send(event)]);
    expect(await countOf('events')).toBe(2);
  });
});

describe('validation and errors', () => {
  it('names every field that is wrong', async () => {
    const response = await send({ type: 'Invoice Paid', extra: 1 });
    expect(response.statusCode).toBe(400);
    const { error } = apiErrorSchema.parse(response.json());
    expect(error.details?.map((detail) => detail.path)).toEqual(['type', 'data', '']);
    expect(error.requestId).toBe(response.headers['x-request-id']);
  });

  it.each([
    ['a bad idempotency key', event, { 'idempotency-key': 'with space' }, 400, 'invalid_request'],
    ['too much data', { type: 'a.b', data: { text: 'x'.repeat(65 * 1024) } }, {}, 413, 'payload_too_large'],
    [
      'a body beyond the server limit',
      { type: 'a.b', data: { text: 'x'.repeat(200 * 1024) } },
      {},
      413,
      'payload_too_large',
    ],
    ['an unknown key', event, { authorization: 'Bearer hk_wrong' }, 401, 'unauthenticated'],
    ['no key', event, { authorization: '' }, 401, 'unauthenticated'],
  ])('answers %s in the error format', async (_, payload, headers, status, code) => {
    const response = await send(payload, headers);
    expect(response.statusCode).toBe(status);
    expect(errorCode(response.body)).toBe(code);
  });

  it('stops counting quota at the limit and stores nothing beyond it', async () => {
    await pool.query('update workspaces set event_quota = 3');
    const statuses = (await Promise.all(Array.from({ length: 6 }, () => send(event)))).map(
      (response) => response.statusCode,
    );
    expect(statuses.sort()).toEqual([202, 202, 202, 403, 403, 403]);
    expect(await countOf('events')).toBe(3);
  });

  it('limits the request rate of a demo key', async () => {
    const demo = await createWorkspace(pool, 'demo');
    const responses = await Promise.all(
      Array.from({ length: 40 }, () => send(event, { authorization: `Bearer ${demo.apiKey}` })),
    );
    const refused = responses.filter((response) => response.statusCode === 429);
    expect(refused.length).toBeGreaterThanOrEqual(9);
    expect(Number(refused[0]?.headers['retry-after'])).toBeGreaterThan(0);
  });

  describe('for each address', () => {
    const remaining = async (api: NestFastifyApplication, headers: Record<string, string>) =>
      (await api.inject({ method: 'POST', url: '/api/demo', headers })).headers['ratelimit-remaining'];

    it('takes the address from the header that the host names', async () => {
      const api = await startApi({ CLIENT_ADDRESS_HEADER: 'CF-Connecting-IP' });
      try {
        expect(await remaining(api, { 'cf-connecting-ip': '192.0.2.1' })).toBe('4');
        expect(await remaining(api, { 'cf-connecting-ip': '2001:db8::1' })).toBe('4');
        expect(await remaining(api, { 'cf-connecting-ip': '192.0.2.1' })).toBe('3');
        // Without a usable address all share the budget of the connection.
        expect(await remaining(api, { 'cf-connecting-ip': 'unknown' })).toBe('4');
        expect(await remaining(api, {})).toBe('3');
      } finally {
        await api.close();
      }
    });

    it('ignores the header unless it is configured', async () => {
      const api = await startApi();
      try {
        expect(await remaining(api, { 'cf-connecting-ip': '192.0.2.1' })).toBe('4');
        expect(await remaining(api, { 'cf-connecting-ip': '192.0.2.2' })).toBe('3');
      } finally {
        await api.close();
      }
    });
  });
});

describe('secrets at rest', () => {
  it('stores neither API keys nor signing secrets in readable form', async () => {
    const endpoint = await createEndpoint(pool, workspace.workspaceId);
    const created = await app.inject({
      method: 'POST',
      url: '/api/api-keys',
      headers: { cookie: workspace.cookie },
      payload: { name: 'Server' },
    });
    const { key } = created.json<{ key: string }>();
    expect((await send(event, { authorization: `Bearer ${key}` })).statusCode).toBe(202);

    const dump = await pool.query<{ row: string }>(
      `select k::text as row from api_keys k union all select s::text from endpoint_secrets s union all select w::text from workspaces w`,
    );
    const stored = dump.rows.map(({ row }) => row).join('\n');
    const session = workspace.cookie.replace('hookline_session=', '');
    for (const secret of [key, workspace.apiKey, session, endpoint.secret]) {
      expect(stored).not.toContain(secret);
      expect(stored).not.toContain(Buffer.from(secret).toString('hex'));
    }
  });
});

it('keeps at most three secrets valid and changes nothing when a rotation is refused', async () => {
  const { id } = await createEndpoint(pool, workspace.workspaceId);
  const rotate = async (overlapSeconds: number): Promise<number> =>
    (
      await app.inject({
        method: 'POST',
        url: `/api/endpoints/${id}/rotate-secret`,
        headers: { cookie: workspace.cookie },
        payload: { overlapSeconds },
      })
    ).statusCode;
  const secrets = async (): Promise<unknown[]> =>
    (
      await pool.query<{ id: string }>(
        'select id, expires_at from endpoint_secrets where endpoint_id = $1 order by id',
        [id],
      )
    ).rows;

  expect([await rotate(3600), await rotate(3600)]).toEqual([200, 200]);
  const before = await secrets();
  expect(before).toHaveLength(3);
  expect(await rotate(3600)).toBe(409);
  expect(await secrets()).toEqual(before);
});

describe('tenant isolation', () => {
  /** Every route that takes an id, with a body that is valid for its owner. */
  const ROUTES: Record<string, { via: 'session' | 'api_key'; body?: object }> = {
    'GET /api/endpoints/{id}': { via: 'session' },
    'PATCH /api/endpoints/{id}': { via: 'session', body: { name: 'Taken over', enabled: false } },
    'DELETE /api/endpoints/{id}': { via: 'session' },
    'POST /api/endpoints/{id}/rotate-secret': { via: 'session', body: { overlapSeconds: 0 } },
    'GET /api/endpoints/{id}/secrets': { via: 'session' },
    'GET /api/deliveries/{id}': { via: 'session' },
    'POST /api/deliveries/{id}/replay': { via: 'session' },
    'DELETE /api/api-keys/{id}': { via: 'session' },
    'GET /v1/events/{id}': { via: 'api_key' },
    'POST /v1/deliveries/{id}/replay': { via: 'api_key' },
  };

  it('covers every route that takes an id', () => {
    const { paths } = createOpenApiDocument(app, { publicOnly: false });
    const routes = Object.entries(paths).flatMap(([path, methods]) =>
      path.includes('{') ? Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`) : [],
    );
    // Receivers are public and check a signature instead of a caller.
    expect(routes.filter((route) => !route.includes('/receivers/')).sort()).toEqual(
      Object.keys(ROUTES).sort(),
    );
  });

  it('answers 404 for resources of another workspace and leaves them unchanged', async () => {
    const receipt = eventReceiptSchema.parse((await send(event)).json());
    const [delivery] = receipt.deliveries;
    await pool.query("update deliveries set status = 'succeeded', finished_at = now()");
    const key = await pool.query<{ id: string }>('select id from api_keys');
    const ids: Record<string, string | undefined> = {
      endpoints: delivery?.endpointId,
      deliveries: delivery?.id,
      'api-keys': key.rows[0]?.id,
      events: receipt.id,
    };
    const snapshot = async (): Promise<unknown> =>
      (
        await pool.query(
          `select (select json_agg(e) from endpoints e) as endpoints, (select json_agg(d) from deliveries d) as deliveries,
                  (select json_agg(s) from endpoint_secrets s) as secrets, (select count(*) from api_keys) as keys`,
        )
      ).rows;
    const intruder = await createWorkspace(pool);
    const before = await snapshot();

    for (const [route, { via, body }] of Object.entries(ROUTES)) {
      const [method, path] = route.split(' ') as ['GET', string];
      const resource = path.split('/').at(2) ?? '';
      const response = await app.inject({
        method,
        url: path.replace('{id}', ids[resource] ?? 'missing'),
        headers:
          via === 'session' ? { cookie: intruder.cookie } : { authorization: `Bearer ${intruder.apiKey}` },
        ...(body === undefined ? {} : { payload: body }),
      });
      expect(`${route} ${response.statusCode}`).toBe(`${route} 404`);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('never lists or replays across workspaces', async () => {
    const receipt = eventReceiptSchema.parse((await send(event)).json());
    await pool.query("update deliveries set status = 'dead', dead_reason = 'exhausted', finished_at = now()");
    const { cookie } = await createWorkspace(pool);
    const list = async (url: string): Promise<unknown> =>
      (await app.inject({ url, headers: { cookie } })).json();
    expect(await list('/api/deliveries')).toEqual({ deliveries: [], nextCursor: null });
    expect(await list(`/api/deliveries?endpointId=${receipt.deliveries[0]?.endpointId}`)).toMatchObject({
      deliveries: [],
    });
    expect(await list('/api/endpoints')).toEqual({ endpoints: [] });
    expect(await list('/api/recent-attempts')).toMatchObject({ attempts: [] });
    expect(await list('/api/overview')).toMatchObject({ lanes: [] });

    for (const payload of [{ allDead: true }, { ids: [receipt.deliveries[0]?.id] }]) {
      const replay = await app.inject({
        method: 'POST',
        url: '/api/deliveries/replay',
        headers: { cookie },
        payload,
      });
      expect(replay.json()).toEqual({ replayed: 0 });
    }
  });

  it('cannot store a delivery that mixes two workspaces', async () => {
    const other = await createWorkspace(pool);
    const foreign = await createEndpoint(pool, other.workspaceId);
    const receipt = eventReceiptSchema.parse((await send(event)).json());
    const insert = pool.query(
      `insert into deliveries (id, workspace_id, event_id, endpoint_id, attempts_left, expires_at)
       values ('dlv_x', $1, $2, $3, 1, now())`,
      [workspace.workspaceId, receipt.id, foreign.id],
    );
    await expect(insert).rejects.toThrow(/foreign key/);
  });

  it('asks for a session or a key on every route that is not public', async () => {
    const { paths } = createOpenApiDocument(app, { publicOnly: false });
    const PUBLIC = new Set(['POST /api/demo', 'GET /healthz', 'GET /readyz', 'POST /receivers/{endpointId}']);
    for (const [path, methods] of Object.entries(paths)) {
      for (const method of Object.keys(methods)) {
        const route = `${method.toUpperCase()} ${path}`;
        if (PUBLIC.has(route)) continue;
        const response = await app.inject({ method: method as 'get', url: path, headers: {} });
        expect(`${route} ${response.statusCode}`).toBe(`${route} 401`);
      }
    }
  });
});

it('refuses external addresses unless the operator allows them', async () => {
  const payload = { target: 'external', name: 'Mine', url: 'https://hooks.example.com', eventTypes: [] };
  const response = await app.inject({
    method: 'POST',
    url: '/api/endpoints',
    headers: { cookie: workspace.cookie },
    payload,
  });
  expect(response.statusCode).toBe(403);
  expect(errorCode(response.body)).toBe('external_endpoints_disabled');
});
