import 'reflect-metadata';
import { createLogger, nestLogger, startTelemetry } from '@hookline/platform';
import { NestFactory } from '@nestjs/core';
import { readWorkerConfig } from './config.js';
import { WorkerModule } from './worker.module.js';

const config = readWorkerConfig(process.env);
const telemetry = startTelemetry({
  service: 'hookline-worker',
  exportSpans: config.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined,
});
const app = await NestFactory.createApplicationContext(WorkerModule.register(config), {
  logger: nestLogger(createLogger('worker', config.LOG_LEVEL)),
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void app
      .close()
      .then(() => telemetry.stop())
      .finally(() => process.exit());
  });
}
