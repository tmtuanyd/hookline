import { Webhook } from 'standardwebhooks';
import { describe, expect, it } from 'vitest';
import { generateSecret, sign, verify, WebhookVerificationError, type WebhookHeaders } from './signature.js';

const secret = generateSecret();
const body = '{"type":"invoice.paid","data":{"note":"Žluťoučký 🐎"}}';
const signed = (options: Partial<Parameters<typeof sign>[0]> = {}): Promise<WebhookHeaders> =>
  sign({ id: 'evt_1', timestamp: new Date(), body, secrets: [secret], ...options });
const reasonOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'accepted',
    (error: unknown) => (error instanceof WebhookVerificationError ? error.reason : String(error)),
  );

describe('compatibility with the official Standard Webhooks library', () => {
  it('accepts our signatures', async () => {
    expect(new Webhook(secret).verify(body, await signed())).toEqual(JSON.parse(body));
  });
  it('produces signatures that we accept', async () => {
    const timestamp = new Date();
    const headers = {
      'webhook-id': 'evt_1',
      'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign('evt_1', timestamp, body),
    };
    expect(await verify({ headers, body, secret })).toEqual(JSON.parse(body));
  });
});

describe('verify', () => {
  it('accepts either secret while a rotation overlaps', async () => {
    const next = generateSecret();
    const headers = await signed({ secrets: [next, secret] });
    expect(await reasonOf(verify({ headers, body, secret }))).toBe('accepted');
    expect(await reasonOf(verify({ headers: new Headers(headers), body, secret: next }))).toBe('accepted');
  });

  it('refuses anything that was changed', async () => {
    const headers = await signed();
    expect(await reasonOf(verify({ headers, body: `${body} `, secret }))).toBe('no_match');
    expect(await reasonOf(verify({ headers: { ...headers, 'webhook-id': 'evt_2' }, body, secret }))).toBe(
      'no_match',
    );
    expect(await reasonOf(verify({ headers, body, secret: generateSecret() }))).toBe('no_match');
  });

  it('refuses old, future and broken timestamps', async () => {
    const at = (offsetMs: number): Date => new Date(Date.now() + offsetMs);
    expect(await reasonOf(verify({ headers: await signed({ timestamp: at(-301_000) }), body, secret }))).toBe(
      'too_old',
    );
    expect(await reasonOf(verify({ headers: await signed({ timestamp: at(302_000) }), body, secret }))).toBe(
      'too_new',
    );
    const headers = { ...(await signed()), 'webhook-timestamp': '1e9' };
    expect(await reasonOf(verify({ headers, body, secret }))).toBe('invalid_timestamp');
  });

  it('survives malformed signature headers', async () => {
    const headers = await signed();
    for (const signature of ['v1,', 'v1,%%%', 'v1a,abc', ',', 'garbage']) {
      expect(
        await reasonOf(verify({ headers: { ...headers, 'webhook-signature': signature }, body, secret })),
      ).toBe('no_match');
    }
    expect(await reasonOf(verify({ headers: {}, body, secret }))).toBe('missing_header');
  });
});
