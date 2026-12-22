import { createHash } from 'node:crypto';
import { z } from 'zod';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

/** Settings that the API and the worker share. */
export const sharedConfigSchema = z.object({
  NODE_ENV: z.string().default('development'),
  DATABASE_URL: z.string().min(1),
  /** Optional. Without it, live updates travel over Postgres NOTIFY and rate limits are per process. */
  REDIS_URL: z.string().optional(),
  /** 32 bytes, base64. Encrypts signing secrets at rest. */
  ENCRYPTION_KEY: z.string().optional(),
  ALLOW_EXTERNAL_ENDPOINTS: flag,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  /** Read by the exporter itself; listed here because it also switches exporting on. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
});
export type SharedConfig = z.infer<typeof sharedConfigSchema>;

/** Parses the environment and names every bad variable at once, instead of failing on first use. */
export function readConfig<Schema extends z.ZodType>(
  schema: Schema,
  env: NodeJS.ProcessEnv,
): z.output<Schema> {
  // An empty variable in a .env or compose file means "not set".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = schema.safeParse(present);
  if (!result.success) throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export function encryptionKey(config: SharedConfig): Buffer {
  if (config.ENCRYPTION_KEY !== undefined) return Buffer.from(config.ENCRYPTION_KEY, 'base64');
  if (config.NODE_ENV === 'production') {
    throw new Error('ENCRYPTION_KEY is required in production. Create one with: openssl rand -base64 32');
  }
  return createHash('sha256').update('hookline development key, not a secret').digest();
}
