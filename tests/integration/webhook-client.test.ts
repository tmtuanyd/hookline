import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebhookClient, type WebhookRequest } from '../../apps/worker/dist/outbound/webhook-client.js';
import { RECEIVER_URL, TestReceiver } from './support/receiver.ts';

/** The outbound client against a real server: what a hostile or broken receiver can do to us. */

let receiver: TestReceiver;
let client: WebhookClient;

beforeAll(async () => {
  receiver = await TestReceiver.start();
  client = new WebhookClient();
});
beforeEach(() => receiver.reset());
afterAll(async () => {
  await client.close();
  await receiver.stop();
});

const webhook = (overrides: Partial<WebhookRequest> = {}): WebhookRequest => ({
  url: `${RECEIVER_URL}/hook`,
  headers: { 'content-type': 'application/json' },
  body: '{}',
  timeoutMs: 1_000,
  ...overrides,
});

describe('addresses supplied by a customer', () => {
  const port = new URL(RECEIVER_URL).port;

  it.each([
    `https://127.0.0.1:${port}/`,
    `https://[::1]:${port}/`,
    `https://localhost:${port}/`,
    'https://169.254.169.254/latest',
  ])('never connects to %s', async (url) => {
    const response = await client.sendExternal(webhook({ url }));
    expect(response.result.outcome).toBe('blocked');
    expect(receiver.requests).toHaveLength(0);
  });

  it('checks the address that the socket really uses, on every connection', async () => {
    // DNS rebinding: a public answer for the check, a private one for the connection.
    const answers = ['93.184.215.14', '127.0.0.1'];
    let lookups = 0;
    const rebinding = new WebhookClient({
      resolver: (_, __, callback) => {
        const address = answers[Math.min(lookups, 1)] ?? '';
        lookups += 1;
        callback(null, [{ address, family: 4 }]);
      },
    });
    const url = `https://rebind.example:${port}/`;
    const first = await rebinding.sendExternal(webhook({ url, timeoutMs: 300 }));
    const second = await rebinding.sendExternal(webhook({ url, timeoutMs: 300 }));
    await rebinding.close();
    // The first lookup was the one the socket used, so there was no second answer to be fooled by.
    expect(first.result.outcome).not.toBe('succeeded');
    expect(second.result).toEqual({ outcome: 'blocked', error: '127.0.0.1 is not a public address' });
    expect(receiver.requests).toHaveLength(0);
  });
});

describe('responses', () => {
  it('stores a redirect as a failure and never contacts its target', async () => {
    receiver.handler = (_, response) =>
      response.writeHead(307, { location: `${RECEIVER_URL}/private` }).end();
    const response = await client.sendToReceiver(webhook());
    expect(response.result).toMatchObject({ outcome: 'http_error', statusCode: 307 });
    expect(receiver.requests.map((request) => request.path)).toEqual(['/hook']);
  });

  it('keeps 16 KB of an endless body and lets go of the connection', async () => {
    let closed = false;
    receiver.handler = (_, response) => {
      response.writeHead(200);
      const chunk = 'x'.repeat(8 * 1024);
      const timer = setInterval(() => response.write(chunk), 1);
      response.on('close', () => {
        closed = true;
        clearInterval(timer);
      });
    };
    const response = await client.sendToReceiver(webhook());
    expect(response.result.outcome).toBe('succeeded');
    expect(response.responseTruncated).toBe(true);
    expect(response.responseBody).toHaveLength(16 * 1024);
    await expect.poll(() => closed).toBe(true);
  });

  it('ends a slow drip at the deadline', async () => {
    receiver.handler = (_, response) => {
      response.writeHead(500);
      const timer = setInterval(() => response.write('.'), 50);
      response.on('close', () => clearInterval(timer));
    };
    const response = await client.sendToReceiver(webhook({ timeoutMs: 400 }));
    expect(response.durationMs).toBeLessThan(800);
    // The status line arrived, so the outcome is known even though the body never ended.
    expect(response.result).toMatchObject({ outcome: 'http_error', statusCode: 500 });
    expect(response.responseTruncated).toBe(true);
  });

  it('reports a receiver that never answers as a timeout', async () => {
    receiver.handler = () => {};
    const response = await client.sendToReceiver(webhook({ timeoutMs: 200 }));
    expect(response.result).toEqual({ outcome: 'timeout', error: 'No response within 0.2 s' });
  });

  it('refuses oversized headers', async () => {
    receiver.handler = (_, response) => response.writeHead(200, { 'x-big': 'x'.repeat(20 * 1024) }).end();
    const response = await client.sendToReceiver(webhook());
    expect(response.result.outcome).toBe('network_error');
  });

  it('drops cookies and characters that the database cannot store', async () => {
    receiver.handler = (_, response) =>
      response.writeHead(200, { 'set-cookie': 'session=1', 'x-ok': '1' }).end('a\u0000b');
    const response = await client.sendToReceiver(webhook());
    expect(response.responseHeaders).toMatchObject({ 'x-ok': '1' });
    expect(response.responseHeaders).not.toHaveProperty('set-cookie');
    expect(response.responseBody).toBe('a\ufffdb');
  });

  it('names a refused connection', async () => {
    const response = await client.sendToReceiver(webhook({ url: 'http://127.0.0.1:1/' }));
    expect(response.result).toEqual({ outcome: 'network_error', error: 'Connection refused' });
  });
});
