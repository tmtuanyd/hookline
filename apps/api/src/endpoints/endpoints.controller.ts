import {
  createEndpointSchema,
  endpointListSchema,
  endpointSchema,
  endpointSecretsSchema,
  rotateSecretSchema,
  updateEndpointSchema,
  type CreateEndpoint,
  type Endpoint,
  type UpdateEndpoint,
} from '@hookline/core';
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { Access } from '../auth/auth.guard.js';
import { Scope, type WorkspaceScope } from '../auth/caller.js';
import { Returns } from '../http/returns.js';
import { EndpointsService } from './endpoints.service.js';

@Controller('api/endpoints')
@Access('session')
export class EndpointsController {
  constructor(private readonly endpoints: EndpointsService) {}

  @Get()
  @Returns(endpointListSchema, { description: 'Endpoints, oldest first' })
  async list(@Scope() scope: WorkspaceScope): Promise<{ endpoints: Endpoint[] }> {
    return { endpoints: await this.endpoints.list(scope) };
  }

  @Post()
  @Returns(endpointSchema, { status: 201, description: 'The new endpoint' })
  create(
    @Scope() scope: WorkspaceScope,
    @Body({ schema: createEndpointSchema }) body: CreateEndpoint,
  ): Promise<Endpoint> {
    return this.endpoints.create(scope, body);
  }

  @Get(':id')
  @Returns(endpointSchema, { description: 'One endpoint' })
  get(@Scope() scope: WorkspaceScope, @Param('id') id: string): Promise<Endpoint> {
    return this.endpoints.get(scope, id);
  }

  @Patch(':id')
  @Returns(endpointSchema, { description: 'The changed endpoint' })
  update(
    @Scope() scope: WorkspaceScope,
    @Param('id') id: string,
    @Body({ schema: updateEndpointSchema }) body: UpdateEndpoint,
  ): Promise<Endpoint> {
    return this.endpoints.update(scope, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  delete(@Scope() scope: WorkspaceScope, @Param('id') id: string): Promise<void> {
    return this.endpoints.delete(scope, id);
  }

  @Post(':id/rotate-secret')
  @HttpCode(200)
  @Returns(endpointSchema, { description: 'The endpoint with its new secret' })
  rotateSecret(
    @Scope() scope: WorkspaceScope,
    @Param('id') id: string,
    @Body({ schema: rotateSecretSchema }) body: { overlapSeconds: number },
  ): Promise<Endpoint> {
    return this.endpoints.rotateSecret(scope, id, body.overlapSeconds);
  }

  @Get(':id/secrets')
  @Returns(endpointSecretsSchema, { description: 'The signing secrets that are valid now' })
  async revealSecrets(
    @Scope() scope: WorkspaceScope,
    @Param('id') id: string,
  ): Promise<{ secrets: { id: string; secret: string; expiresAt: string | null }[] }> {
    return { secrets: await this.endpoints.revealSecrets(scope, id) };
  }
}
