import { createApp } from '../../../apps/api/dist/create-app.js';
import { readApiConfig } from '../../../apps/api/dist/config.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { inject } from 'vitest';
import { TEST_KEY } from './fixtures.ts';

export async function startApi(env: Record<string, string> = {}): Promise<NestFastifyApplication> {
  const app = await createApp(
    readApiConfig({
      DATABASE_URL: inject('databaseUrl'),
      ENCRYPTION_KEY: TEST_KEY.toString('base64'),
      LOG_LEVEL: 'silent',
      ...env,
    }),
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}
