# Architecture

## Context

A business system wants to tell other systems that something happened: an invoice was paid, an order was shipped. It sends one event to Hookline. Hookline signs it and delivers it to every subscribed endpoint, retries while a receiver is down, and keeps a record of each attempt that a person can read and repeat.

In scope: accepting, delivering, retrying, replaying, showing. Out of scope: transforming payloads, ordering, exactly-once delivery, user accounts and billing.

## Components

```mermaid
flowchart LR
  sender["Sender<br/>SDK or HTTP"]
  browser["Dashboard<br/>React, in the browser"]
  receiver["Customer endpoint"]

  subgraph hookline["Hookline"]
    api["API<br/>NestJS on Fastify"]
    worker["Worker, one or more<br/>NestJS"]
    db[("Postgres<br/>events, queue, attempts")]
    bus{{"Message bus<br/>Redis pub/sub or NOTIFY"}}
    test["Built-in test receivers<br/>part of the API process"]
  end

  sender -- "POST /v1/events" --> api
  browser -- "/api/*" --> api
  api -- "SSE /api/live" --> browser
  api -- "event + deliveries,<br/>one transaction" --> db
  api -- "work" --> bus
  bus -- "work" --> worker
  worker -- "claim, SKIP LOCKED<br/>store results" --> db
  worker -- "live" --> bus
  bus -- "live" --> api
  api -- "catch-up after a gap" --> db
  worker -- "signed POST,<br/>public addresses only" --> receiver
  worker -- "signed POST" --> test
```

| Part                                        | Responsibility                                                                                                 | State                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [`packages/core`](../packages/core)         | Rules as plain functions: backoff, breaker, fairness, rate limit, outcome. The zod contract of the HTTP API    | None                                               |
| [`packages/platform`](../packages/platform) | What both processes share: the queue, event ingestion, encryption, message bus, rate limiter, logging, tracing | None                                               |
| [`packages/sdk`](../packages/sdk)           | Typed client for senders, `verify` for receivers                                                               | None                                               |
| [`apps/api`](../apps/api)                   | HTTP API, live stream, test receivers, and the built dashboard as static files                                 | Open streams only                                  |
| [`apps/worker`](../apps/worker)             | Claims and sends deliveries. Takes back expired leases, sends simulated traffic, deletes expired workspaces    | Requests in progress, covered by leases            |
| [`apps/web`](../apps/web)                   | The dashboard                                                                                                  | The last three minutes of attempts, in the browser |

Any number of API and worker processes can run. Neither needs a leader. With more than one API process, set `REDIS_URL`, or each process counts rate limits for itself.

## The life of an event

```mermaid
sequenceDiagram
  participant S as Sender
  participant A as API
  participant D as Postgres
  participant W as Worker
  participant R as Receiver

  S->>A: POST /v1/events, Idempotency-Key
  A->>D: insert event and deliveries, commit
  A-->>S: 202 with the event id
  A-)W: "work" signal (may be lost, the worker also polls)
  W->>D: claim: lock endpoints, count in flight, take due deliveries
  Note over W,D: committed: status delivering, lease set, attempt row in_flight
  W->>R: POST with webhook-id, webhook-timestamp, webhook-signature
  R-->>W: 2xx, an error, or nothing before the deadline
  W->>D: store the result, if attempt_count and status still match
  Note over W,D: succeeded, or pending with a later next_attempt_at, or dead
```

No transaction is open while a request is in progress. The state of a delivery:

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> delivering: claimed
  delivering --> succeeded: 2xx
  delivering --> pending: failed, attempts left
  delivering --> pending: lease expired, attempts left
  delivering --> dead: no attempts left, 410, or blocked address
  pending --> dead: too old
  dead --> pending: replay
  succeeded --> pending: replay
```

### Claiming

[`claimDeliveries`](../packages/platform/src/queue.ts) runs one short transaction:

1. Lock up to 50 endpoints that have due work and are not paused, the one that waited longest first. `SKIP LOCKED` sends a second worker to other endpoints.
2. Count what each one has in flight. The lock makes this number exact across workers.
3. Share the free capacity in turns, so an endpoint with a long backlog cannot take every slot.
4. Move the chosen deliveries to `delivering`, set their leases and insert their attempt rows.

### Pausing an endpoint

After five failures in a row the circuit opens and the claim skips the endpoint. Its waiting deliveries spend no attempts. After the pause a single delivery goes through as a test. If it succeeds the circuit closes, otherwise the next pause is longer.

### Live updates

The worker publishes each start and result, but only for workspaces with an open dashboard. The bus may lose messages. After any interruption the API reads what changed from the database, and the browser merges by delivery and attempt number. See [ADR 3](adr/0003-live-updates-over-sse.md).

On screen, marks are placed once and their layer moves with a single linear animation, so React renders when data changes and not when time passes ([`use-drift.ts`](../apps/web/src/board/use-drift.ts)).

## Data

[One migration](../packages/platform/migrations/0001_init.sql) holds the whole schema, with the reason next to each choice that is not obvious.

- `events.body` is text and not `jsonb`, because those exact bytes are signed.
- `deliveries` is the queue and the history. Check constraints refuse states that make no sense, such as `delivering` without a lease.
- Foreign keys include `workspace_id`, so the database refuses a delivery that mixes two tenants.
- The queue indexes are partial and contain only waiting or running deliveries.

## Interfaces

- **For senders:** `POST /v1/events`, `GET /v1/events/:id`, `POST /v1/deliveries/:id/replay`, with an API key. Described at `/docs` and `/openapi.json`, generated from the schemas that also validate.
- **For receivers:** [Standard Webhooks](https://www.standardwebhooks.com) headers. Tests check our signatures against the official library in both directions.
- **For the dashboard:** `/api/*`, with a session cookie.

## Deployment

[`Dockerfile`](../Dockerfile) builds two images, [`compose.yaml`](../compose.yaml) runs everything on one machine, and [`infra/`](../infra) describes a small AWS setup in Terraform. CI builds and starts the images. The Terraform was never applied. See [known limits](quality.md#known-limits).

```mermaid
flowchart LR
  internet((Internet)) --> alb["Load balancer<br/>public subnets"]
  alb --> api["API tasks<br/>private subnets"]
  worker["Worker tasks<br/>private subnets"] --> nat["NAT gateway<br/>fixed address"] --> internet
  worker -- "test receivers" --> api
  api --> rds[("RDS Postgres<br/>data subnets")]
  worker --> rds
  api --> redis[("ElastiCache Redis<br/>data subnets")]
  worker --> redis
```

## Decisions

1. [The queue is a Postgres table](adr/0001-postgres-as-the-queue.md)
2. [At least once, with leases and fencing](adr/0002-at-least-once-with-leases.md)
3. [Live updates over SSE](adr/0003-live-updates-over-sse.md)
4. [Outbound request protection](adr/0004-outbound-request-protection.md)
5. [NestJS for the API and the worker](adr/0005-nestjs-on-fastify.md)
6. [Fargate, without Kubernetes or Kafka](adr/0006-fargate-without-kubernetes-or-kafka.md)
