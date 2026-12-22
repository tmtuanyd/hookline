import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

/** The API document, generated from the schemas that validate requests. */
export function createOpenApiDocument(
  app: NestFastifyApplication,
  options: { publicOnly: boolean },
): OpenAPIObject {
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Hookline API')
      .setDescription('Send events, look up their deliveries and replay them.')
      .setVersion('1')
      .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'An API key, created in the dashboard' })
      .build(),
  );
  if (!options.publicOnly) return document;
  // The dashboard's own routes change with the dashboard and are not a promise to anybody.
  const paths = Object.fromEntries(
    Object.entries(document.paths).filter(([path]) => path.startsWith('/v1/')),
  );
  return { ...document, paths };
}
