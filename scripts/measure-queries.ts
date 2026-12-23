import { createPool, migrate } from '@hookline/platform';
import { ensureLocalPostgres } from './local-postgres.ts';

/**
 * Runs the queries that matter against 500,000 deliveries, with the indexes and
 * without the ones they rely on. Prints the plan node that reads `deliveries`
 * and the time, so each index has a reason that can be checked.
 */
const postgres = await ensureLocalPostgres('hookline_plans');
const pool = createPool({ url: postgres.url, max: 1, applicationName: 'plans' });

type PlanNode = { 'Node Type': string; 'Index Name'?: string; 'Relation Name'?: string; Plans?: PlanNode[] };

const QUERIES = [
  {
    name: 'claim: due work of one endpoint',
    index: 'deliveries_due',
    sql: `select id from deliveries where endpoint_id = 'ep_1' and status = 'pending' and next_attempt_at <= now()
          order by next_attempt_at limit 10`,
  },
  {
    name: 'claim: what is in flight per endpoint',
    index: 'deliveries_leased',
    sql: `select endpoint_id, count(*) from deliveries where endpoint_id = any('{ep_1,ep_2,ep_3}') and status = 'delivering' group by 1`,
  },
  {
    name: 'dashboard: page of dead letters',
    index: 'deliveries_by_status',
    sql: `select id from deliveries where workspace_id = 'ws_1' and status = 'dead' and id < 'dlv_00400000' order by id desc limit 51`,
  },
  {
    name: 'dashboard: page of all deliveries',
    index: 'deliveries_list',
    sql: `select id from deliveries where workspace_id = 'ws_1' and id < 'dlv_00400000' order by id desc limit 51`,
  },
  {
    name: 'dashboard: page of one endpoint',
    index: 'deliveries_by_endpoint',
    sql: `select id from deliveries where workspace_id = 'ws_1' and endpoint_id = 'ep_1' and id < 'dlv_00400000' order by id desc limit 51`,
  },
];

function reader(node: PlanNode): string {
  if (node['Relation Name'] === 'deliveries') {
    return `${node['Node Type']}${node['Index Name'] === undefined ? '' : ` on ${node['Index Name']}`}`;
  }
  if (node['Index Name'] !== undefined) return `${node['Node Type']} on ${node['Index Name']}`;
  return node.Plans?.map(reader).join(' + ') ?? node['Node Type'];
}

/** The median of nine runs, after two that warm the cache. */
async function explain(sql: string): Promise<string> {
  const times: number[] = [];
  let plan = '';
  for (let run = 0; run < 11; run += 1) {
    const { rows } = await pool.query<{ 'QUERY PLAN': [{ Plan: PlanNode; 'Execution Time': number }] }>(
      `explain (analyze, format json) ${sql}`,
    );
    const result = rows[0]?.['QUERY PLAN'][0];
    if (result === undefined) throw new Error('No plan');
    if (run >= 2) times.push(result['Execution Time']);
    plan = reader(result.Plan);
  }
  return `${(times.toSorted((a, b) => a - b)[4] ?? 0).toFixed(2)} ms, ${plan}`;
}

try {
  await pool.query('drop schema public cascade; create schema public');
  await migrate(pool);
  await pool.query('set statement_timeout = 0; set jit = off');
  // 20 workspaces with 10 endpoints each. 98% has been delivered, 1% is dead, the rest waits or is in flight.
  await pool.query(`
    insert into workspaces (id, name, plan) select 'ws_' || i, 'Plans', 'standard' from generate_series(0, 19) i;
    insert into endpoints (id, workspace_id, name, receiver)
      select 'ep_' || i, 'ws_' || i % 20, 'e', 'healthy' from generate_series(0, 199) i;
    insert into events (id, workspace_id, type, body)
      select 'evt_' || i, 'ws_' || i % 20, 'order.created', '{}' from generate_series(0, 49999) i;
    insert into deliveries (id, workspace_id, event_id, endpoint_id, status, dead_reason, attempts_left, next_attempt_at,
                            lease_expires_at, finished_at, expires_at)
      select 'dlv_' || lpad(n::text, 8, '0'), 'ws_' || w, 'evt_' || ev, 'ep_' || (w + 20 * k), status,
             case when status = 'dead' then 'exhausted' end, 5, now() - n * interval '1 millisecond',
             case when status = 'delivering' then now() + interval '1 minute' end,
             case when status in ('succeeded', 'dead') then now() end, now() + interval '1 day'
      from (select ev * 10 + k as n, ev, ev % 20 as w, k,
                   case when random() < 0.98 then 'succeeded' when random() < 0.5 then 'dead'
                        when random() < 0.99 then 'pending' else 'delivering' end as status
            from generate_series(0, 49999) ev cross join generate_series(0, 9) k) t;
    analyze;
  `);
  await pool.query('vacuum analyze deliveries');
  for (const { name, index, sql } of QUERIES) {
    const withIndex = await explain(sql);
    // Rolled back, so the next query sees the index again.
    await pool.query('begin');
    await pool.query(`drop index ${index}`);
    const without = await explain(sql);
    await pool.query('rollback');
    console.log(`${name}\n  with ${index}: ${withIndex}\n  without: ${without}`);
  }
} finally {
  await pool.end();
  await postgres.stop();
}
