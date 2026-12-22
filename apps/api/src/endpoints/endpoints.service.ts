import {
  PLAN_LIMITS,
  RECOVERY_MS,
  type BreakerView,
  type CreateEndpoint,
  type Endpoint,
  type ReceiverBehaviour,
  type UpdateEndpoint,
} from '@hookline/core';
import {
  firstRow,
  inTransaction,
  Pool,
  rows,
  SecretBox,
  toBreaker,
  WorkSignal,
  type Queryable,
} from '@hookline/platform';
import { generateSecret } from '@hookline/sdk';
import { Inject, Injectable } from '@nestjs/common';
import type { WorkspaceScope } from '../auth/caller.js';
import { API_CONFIG, type ApiConfig } from '../config.js';
import { ApiException, notFound } from '../http/api-exception.js';
import { insertEndpoint, insertSecret } from './endpoint-store.js';

/** Every valid secret adds a signature to the header, so rotations cannot pile up without end. */
const MAX_VALID_SECRETS = 3;

type EndpointRow = {
  id: string;
  name: string;
  external_url: string | null;
  receiver: ReceiverBehaviour | null;
  receiver_changed_at: Date;
  event_types: string[];
  enabled: boolean;
  disabled_reason: 'manual' | 'gone' | null;
  created_at: Date;
  breaker_state: 'closed' | 'open' | 'half_open';
  consecutive_failures: number;
  open_until: Date | null;
  open_count: number;
  waiting: number;
  secrets: { id: string; createdAt: string; expiresAt: string | null }[];
};

@Injectable()
export class EndpointsService {
  constructor(
    private readonly pool: Pool,
    private readonly secrets: SecretBox,
    private readonly workSignal: WorkSignal,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  list(scope: WorkspaceScope): Promise<Endpoint[]> {
    return this.#select(this.pool, scope, null);
  }

  async get(scope: WorkspaceScope, id: string): Promise<Endpoint> {
    const [endpoint] = await this.#select(this.pool, scope, id);
    if (endpoint === undefined) throw notFound('Endpoint');
    return endpoint;
  }

  async create(scope: WorkspaceScope, input: CreateEndpoint): Promise<Endpoint> {
    if (input.target === 'external' && !this.config.ALLOW_EXTERNAL_ENDPOINTS) {
      throw new ApiException(
        'external_endpoints_disabled',
        'This server only delivers to its built-in receivers. Run Hookline yourself with ALLOW_EXTERNAL_ENDPOINTS=true to use your own addresses',
      );
    }
    const id = await inTransaction(this.pool, async (db) => {
      const used = await firstRow<{ count: number }>(
        db,
        `with owner as (select id from workspaces where id = $1 for no key update)
         select count(e.id)::int as count from owner left join endpoints e on e.workspace_id = owner.id`,
        [scope.workspaceId],
      );
      const limit = PLAN_LIMITS[scope.plan].maxEndpoints;
      if ((used?.count ?? 0) >= limit) {
        throw new ApiException(
          'limit_reached',
          `This workspace can have ${limit} endpoints. Delete one first`,
        );
      }
      const created = await insertEndpoint(db, this.secrets, {
        workspaceId: scope.workspaceId,
        name: input.name,
        target:
          input.target === 'external'
            ? { kind: 'external', url: input.url }
            : { kind: 'receiver', receiver: input.receiver },
        eventTypes: input.eventTypes,
      });
      return created.id;
    });
    return this.get(scope, id);
  }

  async update(scope: WorkspaceScope, id: string, input: UpdateEndpoint): Promise<Endpoint> {
    const updated = await firstRow(
      this.pool,
      `update endpoints
       set name = coalesce($3, name),
           event_types = coalesce($4, event_types),
           enabled = coalesce($5, enabled),
           disabled_reason = case when $5::boolean is null then disabled_reason when $5 then null else 'manual' end,
           -- An external endpoint has no behaviour to change.
           receiver = case when receiver is null then null else coalesce($6, receiver) end,
           receiver_changed_at = case when $6::text is null then receiver_changed_at else now() end
       where workspace_id = $1 and id = $2
       returning id`,
      [scope.workspaceId, id, input.name, input.eventTypes, input.enabled, input.receiver],
    );
    if (updated === null) throw notFound('Endpoint');
    // Switching an endpoint back on can make its waiting deliveries due at once.
    this.workSignal.send();
    return this.get(scope, id);
  }

  async delete(scope: WorkspaceScope, id: string): Promise<void> {
    const deleted = await this.pool.query('delete from endpoints where workspace_id = $1 and id = $2', [
      scope.workspaceId,
      id,
    ]);
    if (deleted.rowCount === 0) throw notFound('Endpoint');
  }

  /**
   * Starts signing with a new secret. The previous one keeps signing as well
   * until the overlap ends, so a receiver can switch at any time in between.
   */
  async rotateSecret(scope: WorkspaceScope, id: string, overlapSeconds: number): Promise<Endpoint> {
    await inTransaction(this.pool, async (db) => {
      const endpoint = await firstRow(
        db,
        'select id from endpoints where workspace_id = $1 and id = $2 for no key update',
        [scope.workspaceId, id],
      );
      if (endpoint === null) throw notFound('Endpoint');
      await db.query('delete from endpoint_secrets where endpoint_id = $1 and expires_at <= now()', [id]);
      await db.query(
        `update endpoint_secrets set expires_at = now() + $2 * interval '1 second'
         where endpoint_id = $1 and expires_at is null`,
        [id, overlapSeconds],
      );
      await insertSecret(db, this.secrets, id, generateSecret());
      const valid = await firstRow<{ count: number }>(
        db,
        'select count(*)::int as count from endpoint_secrets where endpoint_id = $1 and (expires_at is null or expires_at > now())',
        [id],
      );
      if ((valid?.count ?? 0) > MAX_VALID_SECRETS) {
        throw new ApiException(
          'conflict',
          'Two earlier secrets are still valid. Wait for one to expire before rotating again',
        );
      }
    });
    return this.get(scope, id);
  }

  async revealSecrets(
    scope: WorkspaceScope,
    id: string,
  ): Promise<{ id: string; secret: string; expiresAt: string | null }[]> {
    const found = await rows<{ id: string; ciphertext: Buffer; expires_at: Date | null }>(
      this.pool,
      `select k.id, k.ciphertext, k.expires_at
       from endpoint_secrets k join endpoints e on e.id = k.endpoint_id
       where e.workspace_id = $1 and e.id = $2 and (k.expires_at is null or k.expires_at > now())
       order by k.expires_at desc nulls first`,
      [scope.workspaceId, id],
    );
    if (found.length === 0) throw notFound('Endpoint');
    return found.map((row) => ({
      id: row.id,
      secret: this.secrets.open(row.ciphertext, id),
      expiresAt: row.expires_at?.toISOString() ?? null,
    }));
  }

  async #select(db: Queryable, scope: WorkspaceScope, id: string | null): Promise<Endpoint[]> {
    const found = await rows<EndpointRow>(
      db,
      `select e.id, e.name, e.external_url, e.receiver, e.receiver_changed_at, e.event_types, e.enabled,
              e.disabled_reason, e.created_at,
              e.breaker_state, e.consecutive_failures, e.open_until, e.open_count,
              (select count(*)::int from deliveries d where d.endpoint_id = e.id and d.status = 'pending') as waiting,
              (select coalesce(json_agg(json_build_object(
                         'id', k.id,
                         'createdAt', to_char(k.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                         'expiresAt', to_char(k.expires_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                       order by k.created_at desc), '[]')
               from endpoint_secrets k
               where k.endpoint_id = e.id and (k.expires_at is null or k.expires_at > now())) as secrets
       from endpoints e
       where e.workspace_id = $1 and ($2::text is null or e.id = $2)
       order by e.id`,
      [scope.workspaceId, id],
    );
    return found.map(toEndpoint);
  }
}

function toEndpoint(row: EndpointRow): Endpoint {
  return {
    id: row.id,
    name: row.name,
    url: row.external_url ?? `/receivers/${row.id}`,
    receiver: row.receiver,
    receiverRecoversAt:
      row.receiver === 'recovering'
        ? new Date(row.receiver_changed_at.getTime() + RECOVERY_MS).toISOString()
        : null,
    eventTypes: row.event_types,
    enabled: row.enabled,
    disabledReason: row.disabled_reason,
    breaker: toBreakerView(row),
    waiting: row.waiting,
    createdAt: row.created_at.toISOString(),
    secrets: row.secrets,
  };
}

function toBreakerView(row: EndpointRow): BreakerView {
  const breaker = toBreaker(row);
  return breaker.state === 'open' ? { ...breaker, openUntil: breaker.openUntil.toISOString() } : breaker;
}
