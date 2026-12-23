# Quality

## Test strategy

Each rule is tested at the lowest level that can prove it. Promises about processes and connections are tested with real processes and a real Postgres, never with a fake database.

| Level       | Command                    | What it proves                                                                                                                                                                     |
| ----------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit        | `npm test`                 | Backoff, breaker, fairness, rate limit, address policy, encryption, SDK signatures, merging of live messages, board and timeline geometry                                          |
| Integration | `npm run test:integration` | The compiled API and worker against Postgres: claims, leases, tenant isolation, idempotency, live catch-up, outbound client, traces                                                |
| Browser     | `npm run test:e2e`         | The main flow against the production build at 1440 and 390 px: send, inspect the request, repair a receiver, replay a dead letter, filters in the address. Fails on console errors |

Reliability cases in the integration suite:

- A worker is killed with `SIGKILL` while the receiver holds its request. Another worker sends the event again with the same `webhook-id`, and the first attempt stays visible as lost.
- Two worker processes share one backlog. Every event arrives once when nothing fails.
- A worker is asked to stop: it finishes its request, takes no new work and exits with 0. If the request takes longer than the grace period, the lease covers it.
- Twenty simultaneous requests with one idempotency key create one event.
- The browser's connection breaks, stays away for long, or the API itself loses the message bus.
- Every route that takes an id is called with the id of another workspace. The list comes from the OpenAPI document, so a new route cannot be forgotten.

To check that the tests notice mistakes, I broke 41 conditions on purpose, 24 in the backend and 17 in the frontend. Ten of these changes survived the first run. Each led to a new test or a sharper assertion, and then all 41 were caught. This was done by hand and is not part of CI.

## Performance

All numbers were measured on one laptop: Apple M4 Pro, 12 cores, 24 GB, Node 26.13. Other programs were running (load average 11 to 13), so a quiet machine should do better. They describe this code on this machine and are no forecast for a server.

### Throughput and latency

`npm run loadtest`, with Postgres 19.0, API, workers and a receiver that answers at once, all over loopback. No network and no TLS, so this is the ceiling of Hookline's own work.

| Measurement                                                    | Result                                             |
| -------------------------------------------------------------- | -------------------------------------------------- |
| Accepting events, 16 clients for 8 s, one endpoint             | 2,838 a second. p50 4.9 ms, p95 11 ms, p99 15.5 ms |
| Accepted until received, 200 events/s to 2 endpoints, 1 worker | p50 4 ms, p95 11 ms, p99 17 ms, longest 39 ms      |
| Emptying 20,000 waiting deliveries over 40 endpoints, 1 worker | 3,104 a second                                     |
| The same with 2 workers                                        | 4,109 a second                                     |
| The same with 4 workers                                        | 5,202 a second                                     |

In each backlog run the receiver counted 20,000 requests and the database 20,000 successes.

Four workers are 1.7 times as fast as one, not four times. They share one database, and here also one processor with the receiver and Postgres. That curve is the reason for the exit plan in [ADR 1](adr/0001-postgres-as-the-queue.md#when-to-revisit).

### Indexes

`npm run measure:queries` fills 500,000 deliveries, then runs each query with its index and again after dropping it. Median of nine runs.

| Query                             | Index                    | With    | Without |
| --------------------------------- | ------------------------ | ------- | ------- |
| Claim: due work of one endpoint   | `deliveries_due`         | 0.01 ms | 0.37 ms |
| Claim: in flight per endpoint     | `deliveries_leased`      | 0.00 ms | 0.05 ms |
| Dashboard: page of dead letters   | `deliveries_by_status`   | 0.01 ms | 2.19 ms |
| Dashboard: page of all deliveries | `deliveries_list`        | 0.02 ms | 0.27 ms |
| Dashboard: page of one endpoint   | `deliveries_by_endpoint` | 0.02 ms | 8.96 ms |

"Without" still uses the best remaining index. For `deliveries_leased` the difference is small; it also has to find expired leases every second, which is not in this table.

### Dashboard

`npm run measure:web` against the production build. The page loads are on a simulated phone: processor four times slower, 1.6 Mbit/s, 150 ms delay. Median of five loads.

| Page              | Largest paint, before | after    | Layout shift, before | after |
| ----------------- | --------------------- | -------- | -------------------- | ----- |
| `/`               | 2,308 ms              | 972 ms   | 0.001                | 0.001 |
| `/app`            | 3,740 ms              | 1,732 ms | 0.166                | 0.01  |
| `/app/deliveries` | 3,836 ms              | 1,948 ms | 0.155                | 0     |

Two changes made the difference. Scripts and styles are compressed with Brotli once, at build time, which took the main script from 356 to 96 kB on the wire. And the page keeps its height while it loads, so the footer no longer jumps.

- The live board keeps the main thread busy 0.6% of the time, measured over ten seconds on the unthrottled laptop.
- CI checks the bundle: 111 of 120 kB for the landing page, 190 of 210 kB for the whole app, 14 of 25 kB of styles, gzipped.
- The delivery list holds about 35 rows in the page however far it is scrolled.

## Accessibility

- axe-core 4 found no WCAG 2.2 A or AA violations on seven pages and the delivery sheet, at 1440 and 390 px, light and dark. It could not decide the contrast of a few overlapping texts on each page; calculated from the colour tokens, text has at least 4.6:1 and the marks on the board at least 3.1:1, hover states included.
- The board works with a keyboard: arrows move between attempts, Enter opens one, Escape returns to it.
- Outcomes differ by shape as well as colour. With reduced motion the board moves in one step every two seconds.
- Not done: a test with a screen reader and with people.

## Security

What an attacker could try, and what stands in the way:

| Threat                                     | Protection                                                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reach internal systems through an endpoint | Public addresses only, checked by the socket's own lookup, so a changing DNS answer does not help. https only, redirects not followed. Off by default. [ADR 4](adr/0004-outbound-request-protection.md) |
| Read another tenant's data                 | Queries filter by workspace, foreign ids answer 404, and composite foreign keys refuse mixed rows                                                                                                       |
| Forge or repeat a webhook                  | HMAC-SHA256 over id, time and body. `verify` in the SDK refuses timestamps more than five minutes off. The receiver removes repeats by `webhook-id`                                                     |
| Steal credentials from the database        | API keys and session tokens are stored as SHA-256 hashes. They are random and long, so a slow hash adds nothing. Signing secrets are encrypted with AES-256-GCM and bound to their endpoint             |
| Use a leaked signing secret                | Rotation, with both secrets signing for ten minutes. At most three are valid at a time                                                                                                                  |
| Exhaust the worker with a hostile receiver | One deadline for the whole request, 16 KB of response, limits per endpoint, and a circuit breaker                                                                                                       |
| Exhaust the API                            | Rate limits per key, and per address for new workspaces. 64 KB of event data. Quotas and a two hour life for demo workspaces                                                                            |
| Script injection through a stored response | Shown as text by React. A Content Security Policy without inline scripts                                                                                                                                |
| Forged requests from another site          | The session cookie is `SameSite=Lax`, so browsers leave it out of a POST from another site, and no GET request changes customer data                                                                    |

## Known limits

**Deployment**

- The public demo is one free Render service with a Neon database and without Redis. It sleeps after 15 minutes without visitors, and nothing is delivered while it sleeps.
- The Docker images have only run in CI, which starts the Compose setup and waits for one delivery. The browser tests run against the production build outside containers.
- The Terraform passes `validate`. It was never planned against an account or applied.

**Delivery**

- At least once: receivers must expect repeats. No order is promised.
- After a worker crash a delivery waits for its lease, up to 25 seconds on the standard plan.
- One Postgres primary is the ceiling, and its backups are part of the delivery guarantee.

**Operation**

- Events of workspaces that do not expire are kept for ever. A real service needs retention, most likely by partitioning `attempts` and `events` by time.
- The key that encrypts signing secrets cannot be rotated without a script that does not exist yet.
- There are traces and logs, but no metrics endpoint and no alerts.
- On RDS the connection is encrypted but the server certificate is not verified. [`secrets.tf`](../infra/secrets.tf) says how to change that.
- No accounts or roles. Whoever holds the session cookie or an API key can do everything in that workspace.

**Dashboard**

- The live board shows at most the last 2,000 attempts when it loads.
- Two very quick submits of the "New endpoint" form could create two endpoints.
