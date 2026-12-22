import { contextFrom, tracer } from '@hookline/platform';
import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { context as otel, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { FastifyRequest } from 'fastify';
import { Observable, tap } from 'rxjs';

/** One server span per API request, continuing the caller's trace if it sent one. */
@Injectable()
export class TracingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const route = request.routeOptions.url ?? 'unknown';
    // The stream stays open for hours; a span that long says nothing.
    if (route === '/api/live') return next.handle();

    const incoming = request.headers['traceparent'];
    const parent = contextFrom(typeof incoming === 'string' ? incoming : null);
    const span = tracer().startSpan(
      `${request.method} ${route}`,
      { kind: SpanKind.SERVER, attributes: { 'http.request.method': request.method, 'http.route': route } },
      parent,
    );
    return new Observable((subscriber) =>
      otel.with(trace.setSpan(parent, span), () =>
        next
          .handle()
          .pipe(
            tap({
              error: (error: unknown) => {
                span.recordException(error instanceof Error ? error : String(error));
                span.setStatus({ code: SpanStatusCode.ERROR });
              },
              finalize: () => span.end(),
            }),
          )
          .subscribe(subscriber),
      ),
    );
  }
}
