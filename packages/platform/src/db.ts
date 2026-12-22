import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

export const Pool = pg.Pool;
export type Pool = pg.Pool;
/** A pool or a client inside a transaction. */
export type Queryable = Pick<pg.Pool, 'query'>;

export function createPool(options: { url: string; max: number; applicationName: string }): Pool {
  const pool = new Pool({
    connectionString: options.url,
    max: options.max,
    application_name: options.applicationName,
    connectionTimeoutMillis: 5_000,
    // A query that runs this long is a bug; fail it instead of holding a connection.
    statement_timeout: 15_000,
  });
  // An idle connection that drops emits here. The pool replaces it; without a listener Node would exit.
  pool.on('error', () => {});
  return pool;
}

export async function inTransaction<Result>(
  pool: Pool,
  work: (client: pg.PoolClient) => Promise<Result>,
): Promise<Result> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch((rollbackError: unknown) => {
      broken = rollbackError instanceof Error ? rollbackError : new Error('Rollback failed');
    });
    throw error;
  } finally {
    client.release(broken);
  }
}

export async function rows<Row extends pg.QueryResultRow>(
  db: Queryable,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await db.query<Row>(text, values)).rows;
}

export async function firstRow<Row extends pg.QueryResultRow>(
  db: Queryable,
  text: string,
  values: unknown[] = [],
): Promise<Row | null> {
  return (await db.query<Row>(text, values)).rows[0] ?? null;
}

const MIGRATIONS = new URL('../migrations/', import.meta.url);
const MIGRATION_LOCK = 7_204_113;

/** Applies pending migrations, each in its own transaction. Safe to run from several processes at once. */
export async function migrate(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await client.query(
      'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
    );
    const applied = new Set(
      (await rows<{ name: string }>(client, 'select name from schema_migrations')).map((row) => row.name),
    );
    const pending = (await readdir(MIGRATIONS))
      .filter((name) => name.endsWith('.sql') && !applied.has(name))
      .sort();
    for (const name of pending) {
      const sql = await readFile(new URL(name, MIGRATIONS), 'utf8');
      try {
        await client.query('begin');
        await client.query(sql);
        await client.query('insert into schema_migrations (name) values ($1)', [name]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`Migration ${name} failed`, { cause: error });
      }
    }
    return pending;
  } finally {
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => {});
    client.release();
  }
}

/** True once every migration shipped with this build has been applied. */
export async function isMigrated(db: Queryable): Promise<boolean> {
  const shipped = (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql'));
  const row = await firstRow<{ count: number }>(
    db,
    'select count(*)::int as count from schema_migrations where name = any($1)',
    [shipped],
  );
  return row?.count === shipped.length;
}
