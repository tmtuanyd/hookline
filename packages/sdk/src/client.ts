export type EventData = Record<string, unknown>;

/** Maps event types to their data. Pass your own to make `events.send` check both. */
export type EventMap = Record<string, EventData>;

export type SentEvent = {
  id: string;
  type: string;
  createdAt: string;
  deliveries: {
    id: string;
    endpointId: string;
    status: 'pending' | 'delivering' | 'succeeded' | 'dead';
    attemptCount: number;
  }[];
};

export type HooklineOptions = {
  apiKey: string;
  baseUrl: string;
  /** Extra tries after a network error, a 429 or a 5xx. */
  maxRetries?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export class HooklineError extends Error {
  override readonly name = 'HooklineError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
  ) {
    super(message);
  }
}

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

export class Hookline<Events extends EventMap = EventMap> {
  readonly #options: Required<HooklineOptions>;

  constructor(options: HooklineOptions) {
    this.#options = { maxRetries: 3, timeoutMs: 10_000, fetch: globalThis.fetch, ...options };
  }

  readonly events = {
    /**
     * Sends an event. Every call carries an idempotency key, generated here if
     * you do not pass one, so a retry after a lost response cannot create a
     * second event. Pass your own key, such as an outbox row id, to stay safe
     * across process restarts as well.
     */
    send: <Type extends keyof Events & string>(
      event: { type: Type; data: Events[Type] },
      options: { idempotencyKey?: string } = {},
    ): Promise<SentEvent> =>
      this.#request<SentEvent>('POST', '/v1/events', {
        body: event,
        idempotencyKey: options.idempotencyKey ?? crypto.randomUUID(),
      }),

    get: (id: string): Promise<SentEvent> =>
      this.#request<SentEvent>('GET', `/v1/events/${encodeURIComponent(id)}`, {}),
  };

  readonly deliveries = {
    /** Queues a finished delivery again with the same webhook-id. */
    replay: (id: string): Promise<{ replayed: number }> =>
      this.#request('POST', `/v1/deliveries/${encodeURIComponent(id)}/replay`, {}),
  };

  async #request<Result>(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; idempotencyKey?: string },
  ): Promise<Result> {
    for (let attempt = 0; ; attempt += 1) {
      const isLastTry = attempt >= this.#options.maxRetries;
      let response: Response;
      try {
        response = await this.#fetch(method, path, options);
      } catch (error) {
        if (isLastTry) throw error;
        await sleep(backoffMs(attempt));
        continue;
      }
      if (response.ok) return (await response.json()) as Result;
      if (isLastTry || !RETRYABLE_STATUSES.has(response.status)) throw await toError(response);
      await sleep(Math.max(backoffMs(attempt), Number(response.headers.get('retry-after') ?? 0) * 1000));
    }
  }

  #fetch(
    method: string,
    path: string,
    options: { body?: unknown; idempotencyKey?: string },
  ): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.#options.apiKey}` };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey;
    // Called as a plain function: browsers reject fetch with a foreign `this`.
    const send = this.#options.fetch;
    return send(new URL(path, this.#options.baseUrl), {
      method,
      headers,
      signal: AbortSignal.timeout(this.#options.timeoutMs),
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  }
}

async function toError(response: Response): Promise<HooklineError> {
  const requestId = response.headers.get('x-request-id');
  const body: unknown = await response.json().catch(() => null);
  if (isErrorBody(body))
    return new HooklineError(response.status, body.error.code, body.error.message, requestId);
  return new HooklineError(response.status, 'unknown', `Hookline answered ${response.status}`, requestId);
}

function isErrorBody(value: unknown): value is { error: { code: string; message: string } } {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const { error } = value;
  if (typeof error !== 'object' || error === null || !('code' in error) || !('message' in error))
    return false;
  return typeof error.code === 'string' && typeof error.message === 'string';
}

function backoffMs(attempt: number): number {
  return 200 * 2 ** attempt * (0.5 + Math.random() / 2);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
