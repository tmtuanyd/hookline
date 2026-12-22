import { describe, expect, it } from 'vitest';
import { nextStep } from './outcome.js';

const http = (statusCode: number, retryAfterMs: number | null = null) =>
  ({ outcome: 'http_error', statusCode, retryAfterMs }) as const;

describe('nextStep', () => {
  it('finishes after a 2xx', () => {
    expect(nextStep({ outcome: 'succeeded', statusCode: 204, retryAfterMs: null }, 3)).toEqual({
      step: 'done',
    });
  });
  it('retries failures, redirects included, while attempts are left', () => {
    expect(nextStep(http(302), 1).step).toBe('retry');
    expect(nextStep(http(429, 5_000), 1)).toEqual({ step: 'retry', retryAfterMs: 5_000 });
    expect(nextStep({ outcome: 'timeout', error: '' }, 1)).toEqual({ step: 'retry', retryAfterMs: null });
  });
  it('gives up when the attempts are used', () => {
    expect(nextStep(http(500), 0)).toMatchObject({ step: 'dead', reason: 'exhausted' });
  });
  it('switches the endpoint off after 410 Gone', () => {
    expect(nextStep(http(410), 4)).toEqual({ step: 'dead', reason: 'endpoint_gone', disableEndpoint: true });
  });
  it('does not retry a blocked address', () => {
    expect(nextStep({ outcome: 'blocked', error: '' }, 4)).toMatchObject({ step: 'dead', reason: 'blocked' });
  });
});
