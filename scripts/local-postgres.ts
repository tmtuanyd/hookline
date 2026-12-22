import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const PORT = 54344;
const DATA_DIR = resolve(import.meta.dirname, '../.data/postgres');

export function localDatabaseUrl(database: string): string {
  return `postgres://postgres:postgres@127.0.0.1:${PORT}/${database}`;
}

/**
 * Makes sure a Postgres with this database is running on port 54344. Starts an
 * embedded one if nothing answers there, so local work needs no Docker.
 */
export async function ensureLocalPostgres(
  database: string,
): Promise<{ url: string; stop: () => Promise<void> }> {
  let stop = async (): Promise<void> => {};
  if (!(await isRunning())) {
    const server = new EmbeddedPostgres({
      databaseDir: DATA_DIR,
      port: PORT,
      user: 'postgres',
      password: 'postgres',
      persistent: true,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      onLog: () => {},
      onError: (message) => {
        if (message instanceof Error) console.error(message);
      },
    });
    if (!existsSync(resolve(DATA_DIR, 'PG_VERSION'))) await server.initialise();
    await server.start();
    stop = () => server.stop();
  }
  await createDatabase(database);
  return { url: localDatabaseUrl(database), stop };
}

async function isRunning(): Promise<boolean> {
  const client = new pg.Client({
    connectionString: localDatabaseUrl('postgres'),
    connectionTimeoutMillis: 1_000,
  });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

async function createDatabase(name: string): Promise<void> {
  const client = new pg.Client({ connectionString: localDatabaseUrl('postgres') });
  await client.connect();
  try {
    const existing = await client.query('select 1 from pg_database where datname = $1', [name]);
    if (existing.rowCount === 0) await client.query(`create database ${pg.escapeIdentifier(name)}`);
  } finally {
    await client.end();
  }
}
