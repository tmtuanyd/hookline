# 5. NestJS for the API and the worker

**Status:** accepted

## Context

Two processes share a database, a queue, a message bus, encryption, logging and tracing. Both must start in a certain order and, more importantly, stop in one: maintenance first, then deliveries, then the connections.

## Options

- **Fastify alone** is smaller and faster to start. Wiring, lifecycle and request scope would be our own code.
- **NestJS on Fastify** brings dependency injection, lifecycle hooks, guards and OpenAPI. It is a structure that many backend teams already know.

## Decision

NestJS 12 with the Fastify adapter. Its rules are kept thin:

- Domain logic (backoff, breaker, fairness, rate limit) is plain functions in `packages/core` with no import from Nest.
- The queue is plain functions that take a database pool.
- One zod schema per request and response. Nest validates with it, OpenAPI is generated from it, and the dashboard parses with it.
- A route without `@Access()` throws. Forgetting it cannot open a route.

## Costs

- Decorators need `emitDecoratorMetadata`, so the processes run compiled code and not the TypeScript source.
- Another layer between a stack trace and the cause.

## When to revisit

If the ingest route becomes the bottleneck, it can move to a small Fastify process that calls the same `ingestEvent`.
