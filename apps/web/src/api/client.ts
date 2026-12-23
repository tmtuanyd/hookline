import {
  apiErrorSchema,
  apiKeyListSchema,
  createdApiKeySchema,
  deliveryDetailSchema,
  deliveryPageSchema,
  endpointListSchema,
  endpointSchema,
  endpointSecretsSchema,
  eventReceiptSchema,
  overviewSchema,
  recentAttemptsSchema,
  replayResultSchema,
  workspaceSchema,
  type BulkReplay,
  type CreateEndpoint,
  type DeliveryFilter,
  type ErrorCode,
  type OverviewWindow,
  type SendEvent,
  type UpdateEndpoint,
} from '@hookline/core';
import type { z } from 'zod';

export class ApiRequestError extends Error {
  override readonly name = 'ApiRequestError';
  constructor(
    readonly code: ErrorCode | 'unreachable',
    message: string,
    readonly details: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal | undefined;
};

async function send(path: string, options: RequestOptions): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      signal: options.signal ?? null,
      ...(options.body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) }),
    });
  } catch (error) {
    // A cancelled request is not a failure. The query library recognises it.
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiRequestError('unreachable', 'Hookline cannot be reached. Check your connection');
  }
  if (response.ok) return response;
  const parsed = apiErrorSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new ApiRequestError('unreachable', `The server answered ${response.status}`);
  const { code, message, details } = parsed.data.error;
  throw new ApiRequestError(code, message, details);
}

/** Parses each response, so a dashboard left open across a deployment fails loudly instead of showing nonsense. */
async function request<Schema extends z.ZodType>(
  schema: Schema,
  path: string,
  options: RequestOptions = {},
): Promise<z.output<Schema>> {
  return schema.parse(await (await send(path, options)).json());
}

async function requestNothing(path: string, options: RequestOptions): Promise<void> {
  await send(path, options);
}

function toQueryString(params: Record<string, string | null | undefined>): string {
  const present = Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1]));
  return present.length === 0 ? '' : `?${new URLSearchParams(present).toString()}`;
}

export const api = {
  createDemo: () => request(workspaceSchema, '/demo', { method: 'POST' }),
  workspace: (signal?: AbortSignal) => request(workspaceSchema, '/workspace', { signal }),
  setTraffic: (trafficEnabled: boolean) =>
    request(workspaceSchema, '/workspace', { method: 'PATCH', body: { trafficEnabled } }),
  deleteWorkspace: () => requestNothing('/workspace', { method: 'DELETE' }),

  recentAttempts: (signal?: AbortSignal) => request(recentAttemptsSchema, '/recent-attempts', { signal }),
  overview: (window: OverviewWindow, signal?: AbortSignal) =>
    request(overviewSchema, `/overview${toQueryString({ window })}`, { signal }),

  endpoints: (signal?: AbortSignal) =>
    request(endpointListSchema, '/endpoints', { signal }).then((r) => r.endpoints),
  createEndpoint: (body: CreateEndpoint) => request(endpointSchema, '/endpoints', { method: 'POST', body }),
  updateEndpoint: (id: string, body: UpdateEndpoint) =>
    request(endpointSchema, `/endpoints/${id}`, { method: 'PATCH', body }),
  deleteEndpoint: (id: string) => requestNothing(`/endpoints/${id}`, { method: 'DELETE' }),
  rotateSecret: (id: string, overlapSeconds: number) =>
    request(endpointSchema, `/endpoints/${id}/rotate-secret`, { method: 'POST', body: { overlapSeconds } }),
  endpointSecrets: (id: string, signal?: AbortSignal) =>
    request(endpointSecretsSchema, `/endpoints/${id}/secrets`, { signal }).then((r) => r.secrets),

  deliveries: (filter: DeliveryFilter, cursor: string | null, signal?: AbortSignal) =>
    request(deliveryPageSchema, `/deliveries${toQueryString({ ...filter, cursor })}`, { signal }),
  delivery: (id: string, signal?: AbortSignal) =>
    request(deliveryDetailSchema, `/deliveries/${encodeURIComponent(id)}`, { signal }),
  replay: (id: string) => request(replayResultSchema, `/deliveries/${id}/replay`, { method: 'POST' }),
  replayMany: (body: BulkReplay) =>
    request(replayResultSchema, '/deliveries/replay', { method: 'POST', body }),

  sendEvent: (body: SendEvent) => request(eventReceiptSchema, '/events', { method: 'POST', body }),

  apiKeys: (signal?: AbortSignal) =>
    request(apiKeyListSchema, '/api-keys', { signal }).then((r) => r.apiKeys),
  createApiKey: (name: string) =>
    request(createdApiKeySchema, '/api-keys', { method: 'POST', body: { name } }),
  revokeApiKey: (id: string) => requestNothing(`/api-keys/${id}`, { method: 'DELETE' }),
};
