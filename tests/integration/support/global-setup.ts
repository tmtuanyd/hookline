import { createPool, migrate } from '@hookline/platform';
import type { TestProject } from 'vitest/node';
import { ensureLocalPostgres } from '../../../scripts/local-postgres.ts';

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string;
  }
}

/** Uses TEST_DATABASE_URL (as CI does) or an embedded Postgres, and starts from an empty schema. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const configured = process.env['TEST_DATABASE_URL'];
  const { url, stop } =
    configured === undefined
      ? await ensureLocalPostgres('hookline_test')
      : { url: configured, stop: () => Promise.resolve() };
  const pool = createPool({ url, max: 2, applicationName: 'test-setup' });
  await pool.query('drop schema public cascade; create schema public');
  await migrate(pool);
  await pool.end();
  project.provide('databaseUrl', url);
  return stop;
}
