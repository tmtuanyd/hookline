import 'reflect-metadata';
import { startTelemetry } from '@hookline/platform';
import { readApiConfig } from './config.js';
import { createApp } from './create-app.js';

const config = readApiConfig(process.env);
const telemetry = startTelemetry({
  service: 'hookline-api',
  exportSpans: config.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined,
});
const app = await createApp(config);
await app.listen(config.PORT, config.HOST);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void app
      .close()
      .then(() => telemetry.stop())
      .finally(() => process.exit());
  });
}
