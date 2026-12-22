import { expect, it, vi } from 'vitest';
import { Hookline, HooklineError } from './client.js';

const receipt = { id: 'evt_1', type: 'invoice.paid', createdAt: '2026-01-01T00:00:00Z', deliveries: [] };
type Events = { 'invoice.paid': { invoiceId: string } };

function clientWith(...answers: (Response | Error)[]) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error('Unexpected request');
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return {
    fetch,
    client: new Hookline<Events>({ apiKey: 'hk_test', baseUrl: 'https://hookline.example', fetch }),
  };
}
const event = { type: 'invoice.paid', data: { invoiceId: 'inv_1' } } as const;

it('retries lost responses with the same idempotency key', async () => {
  const { client, fetch } = clientWith(
    new Error('socket closed'),
    Response.json({}, { status: 503 }),
    Response.json(receipt),
  );
  await expect(client.events.send(event)).resolves.toEqual(receipt);
  const keys = fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('idempotency-key'));
  expect(keys).toHaveLength(3);
  expect(new Set(keys).size).toBe(1);
  expect(keys[0]).toBeTruthy();
});

it('does not retry a request that can never succeed', async () => {
  const error = { error: { code: 'invalid_request', message: 'No', requestId: 'req_1' } };
  const { client, fetch } = clientWith(
    Response.json(error, { status: 400, headers: { 'x-request-id': 'req_1' } }),
  );
  const failure = await client.events.send(event).catch((reason: unknown) => reason);
  expect(failure).toBeInstanceOf(HooklineError);
  expect(failure).toMatchObject({ status: 400, code: 'invalid_request', requestId: 'req_1' });
  expect(fetch).toHaveBeenCalledTimes(1);
});
