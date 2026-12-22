import { PLAN_LIMITS, type Plan } from '@hookline/core';
import { firstRow, hashToken, Pool } from '@hookline/platform';
import { Injectable, SetMetadata, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { ApiException } from '../http/api-exception.js';
import type { Caller } from './caller.js';

export const SESSION_COOKIE = 'hookline_session';

type AccessLevel = 'public' | 'session' | 'api_key';
const ACCESS = 'hookline:access';

/** Who may call a controller or handler. Required: a route without it answers with an error, not with data. */
export const Access = (level: AccessLevel): MethodDecorator & ClassDecorator => SetMetadata(ACCESS, level);

/** The single place where a request becomes a caller. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly pool: Pool,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const level = this.reflector.getAllAndOverride<AccessLevel | undefined>(ACCESS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (level === undefined) throw new Error(`${context.getClass().name} does not declare @Access()`);
    if (level === 'public') return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    request.caller = level === 'session' ? await this.#fromSession(request) : await this.#fromApiKey(request);
    return true;
  }

  async #fromSession(request: FastifyRequest): Promise<Caller> {
    const token = request.cookies[SESSION_COOKIE];
    const workspace =
      token === undefined
        ? null
        : await firstRow<{ id: string; plan: Plan }>(
            this.pool,
            'select id, plan from workspaces where session_hash = $1 and (expires_at is null or expires_at > now())',
            [hashToken(token)],
          );
    if (workspace === null)
      throw new ApiException(
        'unauthenticated',
        'This workspace does not exist or has expired. Open a new one',
      );
    return { kind: 'session', scope: { workspaceId: workspace.id, plan: workspace.plan } };
  }

  async #fromApiKey(request: FastifyRequest): Promise<Caller> {
    const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (token === undefined)
      throw new ApiException('unauthenticated', 'Send your API key as "Authorization: Bearer <key>"');
    const key = await firstRow<{ id: string; workspace_id: string; plan: Plan; is_stale: boolean }>(
      this.pool,
      `select k.id, k.workspace_id, w.plan,
              coalesce(k.last_used_at < now() - interval '1 minute', true) as is_stale
       from api_keys k join workspaces w on w.id = k.workspace_id
       where k.key_hash = $1 and (w.expires_at is null or w.expires_at > now())`,
      [hashToken(token)],
    );
    if (key === null) throw new ApiException('unauthenticated', 'This API key does not exist or was revoked');
    // Once a minute is enough to show when a key was last used, without a write on every request.
    if (key.is_stale)
      await this.pool.query('update api_keys set last_used_at = now() where id = $1', [key.id]);
    return {
      kind: 'api_key',
      apiKeyId: key.id,
      scope: { workspaceId: key.workspace_id, plan: key.plan },
      rate: PLAN_LIMITS[key.plan].apiRate,
    };
  }
}
