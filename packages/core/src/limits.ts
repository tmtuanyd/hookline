import type { Plan } from './retry.js';
import type { RateLimit } from './rate-limit.js';

export type PlanLimits = {
  /** Events a workspace may send in its lifetime. Null means no limit. */
  eventQuota: number | null;
  maxEndpoints: number;
  maxApiKeys: number;
  apiRate: RateLimit;
};

export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  demo: { eventQuota: 1_000, maxEndpoints: 10, maxApiKeys: 3, apiRate: { limit: 30, windowMs: 10_000 } },
  standard: {
    eventQuota: null,
    maxEndpoints: 500,
    maxApiKeys: 50,
    apiRate: { limit: 20_000, windowMs: 10_000 },
  },
};

export const DEMO_WORKSPACE_TTL_MS = 2 * 60 * 60 * 1_000;

/** The largest `data` an event may carry, as JSON. */
export const MAX_EVENT_DATA_BYTES = 64 * 1024;
