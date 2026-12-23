# 1. The queue is a Postgres table

**Status:** accepted

## Context

An accepted event has to reach every endpoint, even if a process dies at the worst moment. Retries can lie up to twelve hours ahead. People look at the queue: they filter it, open one delivery and replay it. Each endpoint needs its own limit and its own circuit breaker.

## Options

| Option                    | In favour                                                                                      | Against                                                                                                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Postgres, SKIP LOCKED** | Event and queue entry in one transaction. Any schedule. The dashboard reads the queue directly | Every delivery costs several row updates. Throughput ends where the primary's write capacity ends                                                                                                        |
| SQS                       | Almost no operation, very high throughput                                                      | Needs an outbox to stay consistent with the database. Delays end at 15 minutes. Messages cannot be queried or selected for replay, so the state lives in Postgres anyway. No per-endpoint limit built in |
| Kafka                     | Very high throughput, replay by offset, several consumers                                      | A slow receiver blocks its whole partition. Retries need extra topics per delay. A cluster to run                                                                                                        |
| Redis with BullMQ         | Fast, delays and retries included                                                              | Two sources of truth again, and durability depends on how Redis is set up                                                                                                                                |

## Decision

`deliveries` is both the record and the queue entry. A claim locks endpoint rows with `for no key update skip locked`, reads what is in flight, and takes due deliveries within each endpoint's limit. See [`queue.ts`](../../packages/platform/src/queue.ts).

I wrote the claim myself instead of using pg-boss or graphile-worker. Both are good, but neither knows a circuit breaker per endpoint that holds work back without spending its attempts, and that rule belongs inside the claim.

## Costs

- Rows change status several times, so autovacuum has to keep up. The queue indexes are partial, which keeps them small.
- All workers compete for one database. [Measured](../quality.md#throughput-and-latency), not guessed.
- The claim is about a hundred lines of SQL and TypeScript that we own.

## When to revisit

- **SQS**, when the table is no longer needed as a queue: an outbox row per delivery, SQS for work that is due within 15 minutes, Postgres only for the schedule and the history. Worth it when the measured claim and completion load nears what one primary can write.
- **Kafka**, when several independent consumers need the same event stream, or volume makes a log the natural source. It would carry events in, not deliveries out.
- **Redis streams**, when losing a few seconds of work after a failover is acceptable. For this product it is not.
