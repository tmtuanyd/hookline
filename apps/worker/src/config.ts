import { readConfig, sharedConfigSchema } from '@hookline/platform';
import { z } from 'zod';

const workerConfigSchema = sharedConfigSchema.extend({
  /** Where the built-in test receivers live. Set by the operator, never by a customer. */
  RECEIVER_BASE_URL: z.url().default('http://127.0.0.1:4117'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(500).default(50),
  WORKER_POLL_MS: z.coerce.number().int().min(10).default(500),
  /** Added to the delivery timeout to get the lease. Must cover storing the result. */
  LEASE_GRACE_MS: z.coerce.number().int().min(100).default(10_000),
  SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).default(20_000),
  /** Serves /healthz and /readyz when set. */
  WORKER_HEALTH_PORT: z.coerce.number().int().optional(),
});
export type WorkerConfig = z.infer<typeof workerConfigSchema>;

export const WORKER_CONFIG = Symbol('WORKER_CONFIG');

export function readWorkerConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  return readConfig(workerConfigSchema, env);
}
