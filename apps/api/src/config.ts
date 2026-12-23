import { readConfig, sharedConfigSchema } from '@hookline/platform';
import { z } from 'zod';

const apiConfigSchema = sharedConfigSchema.extend({
  PORT: z.coerce.number().int().default(4117),
  HOST: z.string().default('127.0.0.1'),
  /** Addresses or CIDR ranges of the proxies whose X-Forwarded-For may be believed, comma separated. */
  TRUSTED_PROXIES: z.string().optional(),
  /**
   * For hosts whose proxies have no fixed addresses: a header that the outermost proxy always
   * overwrites with the client's address. Anyone could forge a header that it only passes on.
   */
  CLIENT_ADDRESS_HEADER: z.string().toLowerCase().optional(),
  /** Folder of the built dashboard. When set, the API serves it too, on one origin. */
  WEB_DIST: z.string().optional(),
  /** Off only for plain http on your own machine. Browsers accept secure cookies on localhost. */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  MAX_DEMO_WORKSPACES: z.coerce.number().int().min(1).default(200),
});
export type ApiConfig = z.infer<typeof apiConfigSchema>;

export const API_CONFIG = Symbol('API_CONFIG');

export function readApiConfig(env: NodeJS.ProcessEnv): ApiConfig {
  return readConfig(apiConfigSchema, env);
}
