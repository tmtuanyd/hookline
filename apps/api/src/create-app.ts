import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import { loggerOptions, nestLogger, createLogger } from '@hookline/platform';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { SwaggerModule } from '@nestjs/swagger';
import { LogController } from 'fastify';
import { AppModule } from './app.module.js';
import type { ApiConfig } from './config.js';
import { createOpenApiDocument } from './openapi.js';

const BODY_LIMIT_BYTES = 128 * 1024;
/** Asked every few seconds by load balancers. */
const QUIET_ROUTES = new Set(['/healthz', '/readyz']);

/** Builds the API without listening, so tests use exactly what production runs. */
export async function createApp(config: ApiConfig): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    logger: loggerOptions('api', config.LOG_LEVEL),
    // Replaced by one line per request, below.
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: () => `req_${randomUUID()}`,
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: config.TRUSTED_PROXIES ?? false,
    // Idle keep-alive connections must not hold up a shutdown.
    forceCloseConnections: 'idle',
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.register(config), adapter, {
    rawBody: true,
    logger: nestLogger(createLogger('api', config.LOG_LEVEL)),
  });

  const fastify = adapter.getInstance();
  fastify.addHook('onRequest', async (request, reply) => {
    void reply.header('x-request-id', request.id);
  });
  fastify.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url;
    if (route !== undefined && QUIET_ROUTES.has(route)) return;
    request.log.info(
      { method: request.method, route, status: reply.statusCode, durationMs: Math.round(reply.elapsedTime) },
      'request completed',
    );
  });
  await app.register(fastifyCookie);
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        // Swagger UI on /docs sets style attributes. Scripts stay limited to our own files.
        styleSrc: ["'self'", "'unsafe-inline'"],
        frameAncestors: ["'none'"],
        // The default would break plain http on localhost.
        upgradeInsecureRequests: null,
      },
    },
  });

  if (config.WEB_DIST !== undefined) {
    const root = resolve(config.WEB_DIST);
    await app.register(fastifyStatic, {
      root,
      index: false,
      wildcard: false,
      // The build puts a .br file next to each script and style sheet.
      preCompressed: true,
      setHeaders: (reply, path) => {
        // Vite puts a content hash in these names, so they never change.
        const isHashed = path.startsWith(join(root, 'assets'));
        void reply.header('cache-control', isHashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }

  SwaggerModule.setup('docs', app, () => createOpenApiDocument(app, { publicOnly: true }), {
    jsonDocumentUrl: 'openapi.json',
    customSiteTitle: 'Hookline API reference',
  });
  return app;
}
