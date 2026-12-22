import type { Plan, RateLimit } from '@hookline/core';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/** The workspace a request may act on. Every service method takes one, and every query filters by its id. */
export type WorkspaceScope = { workspaceId: string; plan: Plan };

export type Caller = { kind: 'session'; scope: WorkspaceScope } | ApiKeyCaller;
type ApiKeyCaller = { kind: 'api_key'; scope: WorkspaceScope; apiKeyId: string; rate: RateLimit };

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by AuthGuard. Absent on public routes. */
    caller?: Caller;
  }
}

/** Injects the workspace of the authenticated caller. There is no other way for a handler to learn a workspace id. */
export const Scope = createParamDecorator((_: unknown, context: ExecutionContext): WorkspaceScope => {
  const { caller } = context.switchToHttp().getRequest<FastifyRequest>();
  if (caller === undefined) throw new Error('@Scope() needs @Access("session") or @Access("api_key")');
  return caller.scope;
});
