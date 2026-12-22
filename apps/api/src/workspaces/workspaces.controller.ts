import { updateWorkspaceSchema, workspaceSchema, type Workspace } from '@hookline/core';
import { Body, Controller, Delete, Get, HttpCode, Inject, Patch, Post, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access, SESSION_COOKIE } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { API_CONFIG, type ApiConfig } from '../config.js';
import { LimitPerAddress } from '../http/rate-limit.guard.js';
import { Returns } from '../http/returns.js';
import { WorkspacesService } from './workspaces.service.js';

@Controller('api')
@Access('session')
export class WorkspacesController {
  constructor(
    private readonly workspaces: WorkspacesService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  /** The one-click start: a private workspace and the cookie that opens it. */
  @Post('demo')
  @Access('public')
  @LimitPerAddress({ limit: 5, windowMs: 10 * 60_000 })
  @Returns(workspaceSchema, { status: 201, description: 'The new workspace' })
  async createDemo(@Res({ passthrough: true }) reply: FastifyReply): Promise<Workspace> {
    const { workspace, sessionToken, expiresAt } = await this.workspaces.createDemo();
    // SameSite=Lax and JSON-only bodies are what protects the dashboard API from cross-site requests.
    void reply.setCookie(SESSION_COOKIE, sessionToken, { ...this.#cookieScope(), expires: expiresAt });
    return workspace;
  }

  @Get('workspace')
  @Returns(workspaceSchema, { description: 'The current workspace' })
  get(@Scope() scope: WorkspaceScope): Promise<Workspace> {
    return this.workspaces.get(scope);
  }

  @Patch('workspace')
  @Returns(workspaceSchema, { description: 'The changed workspace' })
  update(
    @Scope() scope: WorkspaceScope,
    @Body({ schema: updateWorkspaceSchema }) body: { trafficEnabled: boolean },
  ): Promise<Workspace> {
    return this.workspaces.setTraffic(scope, body.trafficEnabled);
  }

  @Delete('workspace')
  @HttpCode(204)
  async delete(
    @Scope() scope: WorkspaceScope,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.workspaces.delete(scope);
    void reply.clearCookie(SESSION_COOKIE, this.#cookieScope());
  }

  #cookieScope(): { path: string; httpOnly: true; sameSite: 'lax'; secure: boolean } {
    return { path: '/', httpOnly: true, sameSite: 'lax', secure: this.config.COOKIE_SECURE };
  }
}
