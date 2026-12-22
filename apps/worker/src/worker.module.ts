import { PlatformModule } from '@hookline/platform';
import { Module, type DynamicModule } from '@nestjs/common';
import { WORKER_CONFIG, type WorkerConfig } from './config.js';
import { DeliveryWorker } from './delivery/delivery-worker.js';
import { HealthServer } from './health.js';
import { Maintenance } from './maintenance/maintenance.js';
import { WebhookClient } from './outbound/webhook-client.js';

@Module({})
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        // Deliveries wait on the network, not on the database, so a small pool serves many of them.
        PlatformModule.register(config, { service: 'worker', maxConnections: 10 }),
      ],
      providers: [
        { provide: WORKER_CONFIG, useValue: config },
        { provide: WebhookClient, useFactory: () => new WebhookClient() },
        DeliveryWorker,
        Maintenance,
        HealthServer,
      ],
    };
  }
}
