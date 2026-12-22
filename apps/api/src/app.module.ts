import { PlatformModule } from '@hookline/platform';
import {
  Module,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
  type DynamicModule,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE, Reflector } from '@nestjs/core';
import { ApiKeysController } from './api-keys/api-keys.controller.js';
import { ApiKeysService } from './api-keys/api-keys.service.js';
import { AuthGuard } from './auth/auth.guard.js';
import { API_CONFIG, type ApiConfig } from './config.js';
import { DeliveriesController } from './deliveries/deliveries.controller.js';
import { DeliveriesService } from './deliveries/deliveries.service.js';
import { EndpointsController } from './endpoints/endpoints.controller.js';
import { EndpointsService } from './endpoints/endpoints.service.js';
import { EventsController } from './events/events.controller.js';
import { EventsService } from './events/events.service.js';
import { PublicApiController } from './events/public-api.controller.js';
import { HealthController } from './health/health.controller.js';
import { ApiException } from './http/api-exception.js';
import { ApiExceptionFilter } from './http/api-exception.filter.js';
import { RateLimitGuard } from './http/rate-limit.guard.js';
import { TracingInterceptor } from './http/tracing.interceptor.js';
import { LiveController } from './live/live.controller.js';
import { LiveService } from './live/live.service.js';
import { OverviewController } from './overview/overview.controller.js';
import { OverviewService } from './overview/overview.service.js';
import { ReceiversController } from './receivers/receivers.controller.js';
import { WebController } from './web/web.controller.js';
import { WorkspacesController } from './workspaces/workspaces.controller.js';
import { WorkspacesService } from './workspaces/workspaces.service.js';

const validationPipe = new StandardSchemaValidationPipe({
  exceptionFactory: (issues) =>
    new ApiException(
      'invalid_request',
      issues[0]?.message ?? 'The request is not valid',
      issues.map((issue) => ({
        path: (issue.path ?? []).map((part) => String(typeof part === 'object' ? part.key : part)).join('.'),
        message: issue.message,
      })),
    ),
});

@Module({})
export class AppModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [PlatformModule.register(config, { service: 'api', maxConnections: 20 })],
      controllers: [
        PublicApiController,
        WorkspacesController,
        EndpointsController,
        DeliveriesController,
        EventsController,
        ApiKeysController,
        OverviewController,
        LiveController,
        ReceiversController,
        HealthController,
        ...(config.WEB_DIST === undefined ? [] : [WebController]),
      ],
      providers: [
        { provide: API_CONFIG, useValue: config },
        ApiKeysService,
        DeliveriesService,
        EndpointsService,
        EventsService,
        LiveService,
        OverviewService,
        WorkspacesService,
        // In this order: who is calling, then how often.
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_INTERCEPTOR, useClass: TracingInterceptor },
        {
          provide: APP_INTERCEPTOR,
          inject: [Reflector],
          useFactory: (reflector: Reflector) => new StandardSchemaSerializerInterceptor(reflector),
        },
        { provide: APP_PIPE, useValue: validationPipe },
        { provide: APP_FILTER, useClass: ApiExceptionFilter },
      ],
    };
  }
}
