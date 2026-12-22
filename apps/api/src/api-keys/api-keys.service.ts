import { PLAN_LIMITS, type ApiKey, type CreatedApiKey } from '@hookline/core';
import { firstRow, hashToken, inTransaction, newId, newToken, Pool, rows } from '@hookline/platform';
import { Injectable } from '@nestjs/common';
import type { WorkspaceScope } from '../auth/caller.js';
import { ApiException, notFound } from '../http/api-exception.js';

type ApiKeyRow = { id: string; name: string; prefix: string; created_at: Date; last_used_at: Date | null };
const COLUMNS = 'id, name, prefix, created_at, last_used_at';

@Injectable()
export class ApiKeysService {
  constructor(private readonly pool: Pool) {}

  async list(scope: WorkspaceScope): Promise<ApiKey[]> {
    const found = await rows<ApiKeyRow>(
      this.pool,
      `select ${COLUMNS} from api_keys where workspace_id = $1 order by id desc`,
      [scope.workspaceId],
    );
    return found.map(toApiKey);
  }

  /** The only moment the key itself is known. Only its hash is stored. */
  create(scope: WorkspaceScope, name: string): Promise<CreatedApiKey> {
    return inTransaction(this.pool, async (db) => {
      // Locking the workspace makes count-then-insert safe against a parallel request.
      const used = await firstRow<{ count: number }>(
        db,
        `with owner as (select id from workspaces where id = $1 for no key update)
         select count(k.id)::int as count from owner left join api_keys k on k.workspace_id = owner.id`,
        [scope.workspaceId],
      );
      const limit = PLAN_LIMITS[scope.plan].maxApiKeys;
      if ((used?.count ?? 0) >= limit) {
        throw new ApiException(
          'limit_reached',
          `This workspace can have ${limit} API keys. Revoke one first`,
        );
      }
      const key = newToken('hk_');
      const created = await firstRow<ApiKeyRow>(
        db,
        `insert into api_keys (id, workspace_id, name, prefix, key_hash) values ($1, $2, $3, $4, $5) returning ${COLUMNS}`,
        [newId('key'), scope.workspaceId, name, key.slice(0, 9), hashToken(key)],
      );
      if (created === null) throw new Error('Insert returned no row');
      return { ...toApiKey(created), key };
    });
  }

  async revoke(scope: WorkspaceScope, id: string): Promise<void> {
    const deleted = await this.pool.query('delete from api_keys where workspace_id = $1 and id = $2', [
      scope.workspaceId,
      id,
    ]);
    if (deleted.rowCount === 0) throw notFound('API key');
  }
}

function toApiKey(row: ApiKeyRow): ApiKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
  };
}
