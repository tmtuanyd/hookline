import { parseRetryAfterMs, type AttemptResult } from '@hookline/core';
import { Agent, request, type Dispatcher } from 'undici';
import {
  BlockedAddressError,
  createGuardedLookup,
  parseExternalUrl,
  type Resolver,
} from './address-policy.js';

/** Enough to debug a receiver, too little to fill the database or the worker's memory. */
const MAX_RESPONSE_BYTES = 16 * 1024;
const MAX_RESPONSE_HEADER_BYTES = 16 * 1024;

export type WebhookRequest = {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
};

export type WebhookResponse = {
  result: AttemptResult;
  durationMs: number;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  responseTruncated: boolean;
};

/**
 * Sends webhooks. Addresses supplied by customers and the operator's own test
 * receivers use separate connection pools: only the second may reach a private
 * address, and nothing a customer enters can select it.
 */
export class WebhookClient {
  readonly #external: Agent;
  readonly #receivers: Agent;

  constructor(options: { resolver?: Resolver } = {}) {
    const limits = { maxHeaderSize: MAX_RESPONSE_HEADER_BYTES, keepAliveTimeout: 10_000 };
    this.#external = new Agent({ ...limits, connect: { lookup: createGuardedLookup(options.resolver) } });
    this.#receivers = new Agent(limits);
  }

  async sendExternal(webhook: WebhookRequest): Promise<WebhookResponse> {
    try {
      parseExternalUrl(webhook.url);
    } catch (error) {
      return failure({ outcome: 'blocked', error: messageOf(error) }, 0);
    }
    return send(webhook, this.#external);
  }

  sendToReceiver(webhook: WebhookRequest): Promise<WebhookResponse> {
    return send(webhook, this.#receivers);
  }

  async close(): Promise<void> {
    await Promise.all([this.#external.destroy(), this.#receivers.destroy()]);
  }
}

async function send(webhook: WebhookRequest, dispatcher: Dispatcher): Promise<WebhookResponse> {
  const startedAt = performance.now();
  const elapsedMs = (): number => Math.round(performance.now() - startedAt);
  // One deadline for DNS, connecting, waiting and reading, so a slow drip cannot extend it.
  const deadline = AbortSignal.timeout(webhook.timeoutMs);
  try {
    // undici's `request` does not follow redirects. A 3xx is stored as a failure and
    // its Location is never contacted, as Standard Webhooks recommends.
    const response = await request(webhook.url, {
      method: 'POST',
      headers: webhook.headers,
      body: webhook.body,
      dispatcher,
      signal: deadline,
    });
    const headers = flattenHeaders(response.headers);
    const isSuccess = response.statusCode >= 200 && response.statusCode < 300;
    const { text, truncated } = await readLimited(response.body);
    return {
      result: {
        outcome: isSuccess ? 'succeeded' : 'http_error',
        statusCode: response.statusCode,
        retryAfterMs: parseRetryAfterMs(headers['retry-after'] ?? null, Date.now()),
      },
      durationMs: elapsedMs(),
      responseHeaders: headers,
      responseBody: text,
      responseTruncated: truncated,
    };
  } catch (error) {
    if (deadline.aborted) {
      return failure(
        { outcome: 'timeout', error: `No response within ${webhook.timeoutMs / 1000} s` },
        elapsedMs(),
      );
    }
    if (error instanceof BlockedAddressError) {
      return failure({ outcome: 'blocked', error: error.message }, elapsedMs());
    }
    return failure({ outcome: 'network_error', error: messageOf(error) }, elapsedMs());
  }
}

/**
 * Reads at most MAX_RESPONSE_BYTES. The status line has already decided the
 * outcome, so a body that is too long or breaks off is cut, not an error.
 */
async function readLimited(
  body: Dispatcher.ResponseData['body'],
): Promise<{ text: string; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        truncated = true;
        break;
      }
    }
  } catch {
    truncated = true;
  }
  const text = Buffer.concat(chunks).subarray(0, MAX_RESPONSE_BYTES).toString('utf8');
  // Postgres text cannot hold NUL characters.
  return { text: text.replaceAll('\u0000', '\ufffd'), truncated };
}

function failure(result: AttemptResult, durationMs: number): WebhookResponse {
  return { result, durationMs, responseHeaders: null, responseBody: null, responseTruncated: false };
}

function flattenHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    // A receiver's cookies are its own business and could be session tokens.
    if (value === undefined || name === 'set-cookie') continue;
    flat[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return flat;
}

const NETWORK_ERRORS: Record<string, string> = {
  ECONNREFUSED: 'Connection refused',
  ECONNRESET: 'The receiver closed the connection',
  UND_ERR_SOCKET: 'The receiver closed the connection',
  ENOTFOUND: 'The host name does not exist',
  EAI_AGAIN: 'The host name could not be resolved',
  EHOSTUNREACH: 'The host cannot be reached',
  UND_ERR_HEADERS_OVERFLOW: 'The response headers are too large',
  UND_ERR_CONNECT_TIMEOUT: 'The connection timed out',
  CERT_HAS_EXPIRED: 'The TLS certificate has expired',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'The TLS certificate is self-signed',
  ERR_TLS_CERT_ALTNAME_INVALID: 'The TLS certificate is for another host name',
};

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown error';
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  return NETWORK_ERRORS[code] ?? (error.message || code || 'Unknown error');
}
