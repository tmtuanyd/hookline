# 3. Live updates: SSE, a lossy bus and a catch-up from the database

**Status:** accepted

## Context

The board shows attempts within a moment of when they happen. Browsers sleep, networks change and API instances restart. A dashboard about lost messages must not lose messages itself.

## Options

- **Polling** every second is simple, but every open tab costs a query each time and marks appear in lumps.
- **WebSocket** adds a second protocol and gives a direction that is not needed: the browser never sends anything.
- **Server-sent events** are plain HTTP, and the browser reconnects by itself with the last id it saw.

For the way from worker to API: a durable stream (Redis Streams, or a table) or a bus that may lose messages (Redis pub/sub, Postgres `NOTIFY`).

## Decision

SSE, and a bus that may lose messages. The database already holds the truth, so a gap is filled from there:

1. The id of each message is a time. On reconnect the server reads the attempts that changed since then, with ten seconds of overlap.
2. The client merges by delivery and attempt number, and a result never goes back to "in flight". Repeats and late messages do no harm.
3. If the gap is longer than five minutes or 500 attempts, or if the API itself lost the bus, the server sends `reset` and the client loads a fresh snapshot.
4. The client also watches for silence. The server speaks every ten seconds; after 25 seconds without a word the client opens a new stream.

Redis is optional behind `MessageBus`. Without `REDIS_URL` the same messages travel over Postgres `NOTIFY`. The same tests run against both.

## Costs

- A catch-up is a query. If an API instance restarts, all its browsers ask at once. The client's reconnect delay spreads this a little, but not on purpose.
- `NOTIFY` limits a message to 8,000 bytes and takes a lock at commit. Fine for a demo, and the reason Redis is there for more.
- An open stream occupies a connection on the API and on the load balancer.

## When to revisit

If many people watch the same busy workspace, send summaries every second in place of single attempts.
