import { readConfig, sharedConfigSchema } from './config.js';
import { createPool, migrate } from './db.js';
import { createLogger } from './logger.js';

/** `node packages/platform/dist/migrate.js`: run once per release, before the API and the worker start. */
const config = readConfig(sharedConfigSchema, process.env);
const logger = createLogger('migrate', config.LOG_LEVEL);
const pool = createPool({ url: config.DATABASE_URL, max: 1, applicationName: 'migrate' });
try {
  const applied = await migrate(pool);
  logger.info({ applied }, applied.length === 0 ? 'database is up to date' : 'migrations applied');
} finally {
  await pool.end();
}
