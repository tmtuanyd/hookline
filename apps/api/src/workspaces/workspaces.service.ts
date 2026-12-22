import {
  DEMO_WORKSPACE_TTL_MS,
  PLAN_LIMITS,
  SIMULATED_EVENT_LIMIT,
  type Plan,
  type Workspace,
} from '@hookline/core';
import { firstRow, hashToken, inTransaction, newId, newToken, Pool, SecretBox } from '@hookline/platform';
import { Inject, Injectable } from '@nestjs/common';
import type { WorkspaceScope } from '../auth/caller.js';
import { API_CONFIG, type ApiConfig } from '../config.js';
import { ApiException, notFound } from '../http/api-exception.js';
import { seedDemoWorkspace } from './demo-seed.js';

/** Any constant works. Holding it makes "count, then insert" atomic across API instances. */
const DEMO_CAPACITY_LOCK = 7_204_114;

type WorkspaceRow = {
  id: string;
  name: string;
  plan: Plan;
  created_at: Date;
  expires_at: Date | null;
  events_used: number;
  event_quota: number | null;
  traffic_enabled: boolean;
  traffic_sent: number;
  dead_letters: number;
  waiting: number;
  oldest_due_age_ms: number | null;
  workers_online: number;
};

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly pool: Pool,
    private readonly secrets: SecretBox,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  /** Creates a workspace that deletes itself, and the session token that opens it. */
  async createDemo(): Promise<{ workspace: Workspace; sessionToken: string; expiresAt: Date }> {
    const id = newId('ws');
    const sessionToken = newToken('');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEMO_WORKSPACE_TTL_MS);
    await inTransaction(this.pool, async (db) => {
      await db.query('select pg_advisory_xact_lock($1)', [DEMO_CAPACITY_LOCK]);
      const created = await firstRow(
        db,
        `insert into workspaces (id, name, plan, session_hash, created_at, expires_at, event_quota, traffic_enabled, last_seen_at)
         select $1, 'Demo shop', 'demo', $2, $3, $4, $5, true, $3
         where (select count(*) from workspaces where plan = 'demo' and expires_at > now()) < $6
         returning id`,
        [
          id,
          hashToken(sessionToken),
          now,
          expiresAt,
          PLAN_LIMITS.demo.eventQuota,
          this.config.MAX_DEMO_WORKSPACES,
        ],
      );
      if (created === null) {
        throw new ApiException(
          'limit_reached',
          'Every demo workspace is taken right now. Try again in a few minutes',
        );
      }
    });
    // Seeding takes a moment, so it does not hold the lock above.
    await inTransaction(this.pool, (db) =>
      seedDemoWorkspace(db, this.secrets, { workspaceId: id, now, random: Math.random }),
    );
    return { workspace: await this.get({ workspaceId: id, plan: 'demo' }), sessionToken, expiresAt };
  }

  async get(scope: WorkspaceScope): Promise<Workspace> {
    const row = await firstRow<WorkspaceRow>(
      this.pool,
      `select w.id, w.name, w.plan, w.created_at, w.expires_at, w.events_used, w.event_quota, w.traffic_enabled, w.traffic_sent,
              (select count(*)::int from deliveries d where d.workspace_id = w.id and d.status = 'dead') as dead_letters,
              q.waiting, q.oldest_due_age_ms,
              (select count(*)::int from workers where last_seen_at > now() - interval '15 seconds') as workers_online
       from workspaces w
       cross join lateral (
         select count(*)::int as waiting,
                -- Work held back by an open circuit is waiting on purpose, so it is not queue delay.
                (extract(epoch from now() - min(d.next_attempt_at)
                   filter (where d.next_attempt_at <= now() and e.enabled and e.breaker_state = 'closed')) * 1000)::int as oldest_due_age_ms
         from deliveries d join endpoints e on e.id = d.endpoint_id
         where d.workspace_id = w.id and d.status = 'pending'
       ) q
       where w.id = $1`,
      [scope.workspaceId],
    );
    if (row === null) throw notFound('Workspace');
    return {
      id: row.id,
      name: row.name,
      plan: row.plan,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at?.toISOString() ?? null,
      eventsUsed: row.events_used,
      eventQuota: row.event_quota,
      maxEndpoints: PLAN_LIMITS[row.plan].maxEndpoints,
      trafficEnabled: row.traffic_enabled,
      trafficExhausted: row.traffic_sent >= SIMULATED_EVENT_LIMIT,
      externalEndpointsAllowed: this.config.ALLOW_EXTERNAL_ENDPOINTS,
      deadLetters: row.dead_letters,
      queue: {
        waiting: row.waiting,
        oldestDueAgeMs: row.oldest_due_age_ms,
        workersOnline: row.workers_online,
      },
    };
  }

  async setTraffic(scope: WorkspaceScope, isEnabled: boolean): Promise<Workspace> {
    await this.pool.query('update workspaces set traffic_enabled = $2 where id = $1', [
      scope.workspaceId,
      isEnabled,
    ]);
    return this.get(scope);
  }

  async delete(scope: WorkspaceScope): Promise<void> {
    await this.pool.query('delete from workspaces where id = $1', [scope.workspaceId]);
  }
}
