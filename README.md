# Hookline

Webhook delivery that keeps trying until it lands, and shows every attempt.

Send one event. Hookline signs it, delivers it to each subscribed endpoint, retries with growing waits, pauses endpoints that are down, and keeps what failed so you can replay it.

**Live demo: <https://hookline-w30r.onrender.com>** (on a free server that sleeps when idle: the first visit can take a minute)

![The live board: one lane for each endpoint, with arcs between a failed attempt and the next one](docs/board.png)

This is a personal project. It has no customers. The traffic in the demo and in these screenshots is simulated and marked as such in the app.

## Run it

Node 24 or newer. No Docker and no database needed: a Postgres is installed with the packages.

```sh
npm install
npm run build && npm start     # http://localhost:4117
```

"Open a live workspace" gives you a private workspace with six test receivers. Set one to "Always fails" and watch the retries, the pause and the recovery. API reference at `/docs`.

`npm run dev` reloads on changes, at <http://localhost:4107>. Tests: `npm test`, `npm run test:integration`, `npm run test:e2e` (after a build).

`compose.yaml` runs the same with Redis and two workers. CI starts this setup on every push and waits for a delivery.

## What it does

![One delivery: a failed attempt, the wait, the success and the request that was sent](docs/delivery.png)

- **Events API** with idempotency keys, a typed SDK and generated OpenAPI
- **Delivery** with [Standard Webhooks](https://www.standardwebhooks.com) signatures, secret rotation with overlap, backoff with jitter, a circuit breaker and a concurrency limit per endpoint, and dead letters
- **Live dashboard** over SSE that catches up after a lost connection, with replay of one, several or all
- **Protection** against requests into the internal network, and tenant isolation that is tested on every route
- **Traces** from the API request through the queue to each attempt, with OpenTelemetry

## The guarantee

Delivery is **at least once**. An event is in the database before the API answers. If a worker dies after a receiver accepted a request but before the result was stored, the event is sent again with the same `webhook-id`. Order is not guaranteed.

So a receiver has to verify the signature, store the `webhook-id` under a unique constraint together with its own work, skip ids it has seen, and answer 2xx quickly:

```ts
import { verify } from '@hookline/sdk';

const event = await verify({ headers: request.headers, body: rawBody, secret });
await db.transaction(async (tx) => {
  // Your own insert with `on conflict do nothing`: true if it added a row.
  const isNew = await tx.insertOnce('processed_webhooks', request.headers['webhook-id']);
  if (isNew) await handle(tx, event);
});
```

## How it is built

TypeScript throughout. NestJS on Fastify for the API and for a separate worker, PostgreSQL, optional Redis, React with TanStack Query. The queue is a Postgres table that workers read with `FOR UPDATE SKIP LOCKED`. More in [architecture](docs/architecture.md).

| Decision                                                                                | Gives                                                       | Costs                                              |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------- |
| [Postgres as the queue](docs/adr/0001-postgres-as-the-queue.md)                         | Event and queue entry in one transaction, one system to run | One primary is the ceiling                         |
| [Leases instead of open transactions](docs/adr/0002-at-least-once-with-leases.md)       | Slow receivers hold no database connection                  | Up to 25 s until a dead worker's work is picked up |
| [SSE with a catch-up from the database](docs/adr/0003-live-updates-over-sse.md)         | The message bus may lose messages, the board does not       | A query for each reconnect                         |
| [Address check inside the connection](docs/adr/0004-outbound-request-protection.md)     | A changing DNS answer cannot get past it                    | No delivery into private networks                  |
| [Fargate, no Kubernetes or Kafka](docs/adr/0006-fargate-without-kubernetes-or-kafka.md) | A setup that a small team can run                           | Scaling on backlog has to be added                 |

**When to move on from the Postgres queue:** to SQS when the write load of claiming and completing gets near what one primary can take, with Postgres keeping schedule and history. To Kafka when several systems want to read the same stream of events. Redis streams fit only if losing the last seconds after a failover is acceptable.

On one laptop, everything over loopback: 200 events a second to two endpoints reached their receiver in 11 ms at the 95th percentile, and one worker emptied a backlog at 3,104 deliveries a second. [Method, hardware and more numbers](docs/quality.md#performance).

## Known limits

The [Terraform](infra) is written and statically checked, but was never planned or applied. The demo runs on Render from [render.yaml](render.yaml), with the API and the worker in one service. Events are kept for ever, there are no user accounts, and there is no metrics endpoint. [The full list](docs/quality.md#known-limits).

## Configuration

| Variable                      | Needed                     | Meaning                                                                  |
| ----------------------------- | -------------------------- | ------------------------------------------------------------------------ |
| `DATABASE_URL`                | in a deployment            | Postgres                                                                 |
| `ENCRYPTION_KEY`              | in production              | 32 bytes, base64. Encrypts signing secrets                               |
| `REDIS_URL`                   | with several API instances | Shared rate limits and live messages                                     |
| `RECEIVER_BASE_URL`           | in a deployment, worker    | Where the worker finds the API's test receivers                          |
| `TRUSTED_PROXIES`             | behind a proxy, API        | Addresses that may name the client, or all visitors share one rate limit |
| `CLIENT_ADDRESS_HEADER`       | instead of the line above  | A header that the host always overwrites with the client's address       |
| `ALLOW_EXTERNAL_ENDPOINTS`    | no, default `false`        | Lets workspaces deliver to their own https addresses                     |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no                         | Where traces go                                                          |

## More

[Architecture](docs/architecture.md) · [Decisions](docs/adr) · [Technical tasks](docs/tasks.md) · [Quality, performance and security](docs/quality.md)

Ideas came from [Standard Webhooks](https://www.standardwebhooks.com) (signatures and retry advice), [Svix](https://github.com/svix/svix-webhooks) (what a webhook service should show its users), [graphile-worker](https://github.com/graphile/worker) and [pg-boss](https://github.com/timgit/pg-boss) (Postgres queues), and Stripe's [smokescreen](https://github.com/stripe/smokescreen) (outbound protection). No code was copied from them.

MIT licence. Fonts are listed in [CREDITS.md](CREDITS.md).
