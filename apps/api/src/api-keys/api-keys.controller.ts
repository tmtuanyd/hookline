import {
  apiKeyListSchema,
  createApiKeySchema,
  createdApiKeySchema,
  type ApiKey,
  type CreatedApiKey,
} from '@hookline/core';
import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Access } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { Returns } from '../http/returns.js';
import { ApiKeysService } from './api-keys.service.js';

@Controller('api/api-keys')
@Access('session')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Get()
  @Returns(apiKeyListSchema, { description: 'API keys, newest first' })
  async list(@Scope() scope: WorkspaceScope): Promise<{ apiKeys: ApiKey[] }> {
    return { apiKeys: await this.apiKeys.list(scope) };
  }

  @Post()
  @Returns(createdApiKeySchema, { status: 201, description: 'The key, shown this once' })
  create(
    @Scope() scope: WorkspaceScope,
    @Body({ schema: createApiKeySchema }) body: { name: string },
  ): Promise<CreatedApiKey> {
    return this.apiKeys.create(scope, body.name);
  }

  @Delete(':id')
  @HttpCode(204)
  revoke(@Scope() scope: WorkspaceScope, @Param('id') id: string): Promise<void> {
    return this.apiKeys.revoke(scope, id);
  }
}
