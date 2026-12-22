import { z } from 'zod';
import { ATTEMPT_OUTCOMES } from './outcome.js';

/**
 * The HTTP contract. The API validates with these schemas and generates its
 * OpenAPI document from them; the dashboard parses responses with them.
 */

const timestamp = z.iso.datetime();

export const DELIVERY_STATUSES = ['pending', 'delivering', 'succeeded', 'dead'] as const;
export const DEAD_REASONS = ['exhausted', 'blocked', 'endpoint_gone', 'expired'] as const;
export const ATTEMPT_TRIGGERS = ['first', 'retry', 'replay'] as const;
export const RECEIVER_BEHAVIOURS = ['healthy', 'flaky', 'slow', 'recovering', 'failing', 'timeout'] as const;

export const deliveryStatusSchema = z.enum(DELIVERY_STATUSES);
export const attemptOutcomeSchema = z.enum(ATTEMPT_OUTCOMES);
export const receiverBehaviourSchema = z.enum(RECEIVER_BEHAVIOURS);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;
export type ReceiverBehaviour = z.infer<typeof receiverBehaviourSchema>;
export type AttemptTrigger = (typeof ATTEMPT_TRIGGERS)[number];

// Errors ---------------------------------------------------------------------

export const ERROR_CODES = [
  'invalid_request',
  'unauthenticated',
  'not_found',
  'idempotency_conflict',
  'limit_reached',
  'external_endpoints_disabled',
  'rate_limited',
  'payload_too_large',
  'conflict',
  'internal_error',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    requestId: z.string(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

// Public API: events ---------------------------------------------------------

export const eventTypeSchema = z
  .string()
  .max(100)
  .regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/, 'Use lower-case words separated by dots, such as invoice.paid')
  .meta({ example: 'invoice.paid' });

export const sendEventSchema = z.strictObject({
  type: eventTypeSchema,
  data: z
    .record(z.string(), z.json())
    .meta({ example: { invoiceId: 'inv_1042', amount: 12900, currency: 'usd' } }),
});
export type SendEvent = z.infer<typeof sendEventSchema>;

/** Printable ASCII, so the key survives logs, proxies and a header round trip unchanged. */
export const idempotencyKeySchema = z
  .string()
  .regex(/^[\x21-\x7e]{1,255}$/, 'Use 1 to 255 printable ASCII characters without spaces');

export const eventReceiptSchema = z.object({
  id: z.string(),
  type: z.string(),
  createdAt: timestamp,
  deliveries: z.array(
    z.object({
      id: z.string(),
      endpointId: z.string(),
      status: deliveryStatusSchema,
      attemptCount: z.number(),
    }),
  ),
});
export type EventReceipt = z.infer<typeof eventReceiptSchema>;

// Workspace ------------------------------------------------------------------

export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  plan: z.enum(['demo', 'standard']),
  createdAt: timestamp,
  expiresAt: timestamp.nullable(),
  eventsUsed: z.number(),
  eventQuota: z.number().nullable(),
  maxEndpoints: z.number(),
  trafficEnabled: z.boolean(),
  trafficExhausted: z.boolean(),
  externalEndpointsAllowed: z.boolean(),
  deadLetters: z.number(),
  queue: z.object({
    waiting: z.number(),
    oldestDueAgeMs: z.number().nullable(),
    workersOnline: z.number(),
  }),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const updateWorkspaceSchema = z.strictObject({ trafficEnabled: z.boolean() });

// Endpoints ------------------------------------------------------------------

export const breakerSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('closed'), consecutiveFailures: z.number() }),
  z.object({ state: z.literal('open'), openUntil: timestamp, openCount: z.number() }),
  z.object({ state: z.literal('half_open'), openCount: z.number() }),
]);
export type BreakerView = z.infer<typeof breakerSchema>;

export const endpointSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  receiver: receiverBehaviourSchema.nullable(),
  receiverRecoversAt: timestamp.nullable(),
  eventTypes: z.array(z.string()),
  enabled: z.boolean(),
  disabledReason: z.enum(['manual', 'gone']).nullable(),
  breaker: breakerSchema,
  waiting: z.number(),
  createdAt: timestamp,
  secrets: z.array(z.object({ id: z.string(), createdAt: timestamp, expiresAt: timestamp.nullable() })),
});
export type Endpoint = z.infer<typeof endpointSchema>;
export const endpointListSchema = z.object({ endpoints: z.array(endpointSchema) });

const endpointName = z.string().trim().min(1, 'Give the endpoint a name').max(60);
const eventTypeFilter = z.array(eventTypeSchema).max(20);

export const createEndpointSchema = z.discriminatedUnion('target', [
  z.strictObject({
    target: z.literal('receiver'),
    name: endpointName,
    receiver: receiverBehaviourSchema,
    eventTypes: eventTypeFilter,
  }),
  z.strictObject({
    target: z.literal('external'),
    name: endpointName,
    url: z.url({ protocol: /^https$/, error: 'Enter a full https:// address' }).max(2000),
    eventTypes: eventTypeFilter,
  }),
]);
export type CreateEndpoint = z.infer<typeof createEndpointSchema>;

export const updateEndpointSchema = z.strictObject({
  name: endpointName.optional(),
  enabled: z.boolean().optional(),
  receiver: receiverBehaviourSchema.optional(),
  eventTypes: eventTypeFilter.optional(),
});
export type UpdateEndpoint = z.infer<typeof updateEndpointSchema>;

export const rotateSecretSchema = z.strictObject({
  overlapSeconds: z
    .number()
    .int()
    .min(0)
    .max(7 * 24 * 3600),
});

export const endpointSecretsSchema = z.object({
  secrets: z.array(z.object({ id: z.string(), secret: z.string(), expiresAt: timestamp.nullable() })),
});

// Deliveries -----------------------------------------------------------------

const attemptSummarySchema = z.object({
  number: z.number(),
  trigger: z.enum(ATTEMPT_TRIGGERS),
  outcome: attemptOutcomeSchema,
  statusCode: z.number().nullable(),
  startedAt: timestamp,
  durationMs: z.number().nullable(),
  retryAt: timestamp.nullable(),
});
export type AttemptSummary = z.infer<typeof attemptSummarySchema>;

export const deliverySchema = z.object({
  id: z.string(),
  eventId: z.string(),
  eventType: z.string(),
  endpointId: z.string(),
  endpointName: z.string(),
  status: deliveryStatusSchema,
  deadReason: z.enum(DEAD_REASONS).nullable(),
  simulated: z.boolean(),
  createdAt: timestamp,
  finishedAt: timestamp.nullable(),
  nextAttemptAt: timestamp.nullable(),
  attemptsLeft: z.number(),
  attempts: z.array(attemptSummarySchema),
});
export type Delivery = z.infer<typeof deliverySchema>;

export const deliveryFilterSchema = z.object({
  status: deliveryStatusSchema.optional(),
  endpointId: z.string().max(40).optional(),
  eventType: z.string().max(100).optional(),
});
export type DeliveryFilter = z.infer<typeof deliveryFilterSchema>;

export const deliveryQuerySchema = deliveryFilterSchema.extend({
  cursor: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const deliveryPageSchema = z.object({
  deliveries: z.array(deliverySchema),
  nextCursor: z.string().nullable(),
});
export type DeliveryPage = z.infer<typeof deliveryPageSchema>;

const headersSchema = z.record(z.string(), z.string());

export const attemptDetailSchema = attemptSummarySchema.extend({
  error: z.string().nullable(),
  requestUrl: z.string().nullable(),
  requestHeaders: headersSchema.nullable(),
  responseHeaders: headersSchema.nullable(),
  responseBody: z.string().nullable(),
  responseTruncated: z.boolean(),
  workerId: z.string(),
  traceId: z.string().nullable(),
});
export type AttemptDetail = z.infer<typeof attemptDetailSchema>;

export const deliveryDetailSchema = deliverySchema.omit({ attempts: true }).extend({
  body: z.string(),
  attempts: z.array(attemptDetailSchema),
  /** Set while the endpoint's circuit is open and this delivery is waiting behind it. */
  heldUntil: timestamp.nullable(),
  /** What the built-in receiver recorded. Null for external endpoints. */
  receiverLog: z.object({ requestsAccepted: z.number(), timesProcessed: z.number() }).nullable(),
});
export type DeliveryDetail = z.infer<typeof deliveryDetailSchema>;

export const bulkReplaySchema = z.union([
  z.strictObject({ ids: z.array(z.string().max(40)).min(1).max(100) }),
  z.strictObject({ allDead: z.literal(true), endpointId: z.string().max(40).optional() }),
]);
export type BulkReplay = z.infer<typeof bulkReplaySchema>;
export const replayResultSchema = z.object({ replayed: z.number() });

// API keys -------------------------------------------------------------------

export const createApiKeySchema = z.strictObject({ name: z.string().trim().min(1, 'Name the key').max(40) });
export const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: timestamp,
  lastUsedAt: timestamp.nullable(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;
export const apiKeyListSchema = z.object({ apiKeys: z.array(apiKeySchema) });
export const createdApiKeySchema = apiKeySchema.extend({ key: z.string() });
export type CreatedApiKey = z.infer<typeof createdApiKeySchema>;

// Overview and live updates --------------------------------------------------

export const OVERVIEW_WINDOWS = ['15m', '1h'] as const;
export const overviewQuerySchema = z.object({ window: z.enum(OVERVIEW_WINDOWS).default('15m') });
export type OverviewWindow = (typeof OVERVIEW_WINDOWS)[number];

const statsSchema = z.object({
  attempts: z.number(),
  succeeded: z.number(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
});
export type Stats = z.infer<typeof statsSchema>;

const bucketSchema = z.object({
  at: timestamp,
  succeeded: z.number(),
  failed: z.number(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
});
export type Bucket = z.infer<typeof bucketSchema>;

export const overviewSchema = z.object({
  window: z.enum(OVERVIEW_WINDOWS),
  bucketMs: z.number(),
  from: timestamp,
  to: timestamp,
  total: z.object({ stats: statsSchema, buckets: z.array(bucketSchema) }),
  lanes: z.array(z.object({ endpointId: z.string(), stats: statsSchema, buckets: z.array(bucketSchema) })),
});
export type Overview = z.infer<typeof overviewSchema>;

export const laneAttemptSchema = attemptSummarySchema.extend({
  deliveryId: z.string(),
  endpointId: z.string(),
  eventType: z.string(),
  deliveryStatus: deliveryStatusSchema,
});
export type LaneAttempt = z.infer<typeof laneAttemptSchema>;
export const recentAttemptsSchema = z.object({ serverTime: timestamp, attempts: z.array(laneAttemptSchema) });

/**
 * Messages on the event stream. Each carries the time to resume from as its SSE
 * id. `attempt` messages may repeat after a reconnect, so clients must merge
 * them by delivery and attempt number.
 */
export const liveMessageSchema = z.discriminatedUnion('kind', [
  /** Sent on connect and every few seconds. Proves the stream is alive and lets the client correct its clock. */
  z.object({ kind: z.literal('time'), serverTime: timestamp }),
  z.object({ kind: z.literal('attempts'), attempts: z.array(laneAttemptSchema) }),
  z.object({ kind: z.literal('endpoint'), endpointId: z.string() }),
  /** The gap was too large to replay. Fetch everything again. */
  z.object({ kind: z.literal('reset') }),
]);
export type LiveMessage = z.infer<typeof liveMessageSchema>;
