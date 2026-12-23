# 2. At least once, with leases and fencing

**Status:** accepted

## Context

A worker sends an HTTP request and then stores the result. It can die between the two. Nobody can tell from the outside whether the receiver got the request, so "exactly once" over HTTP is not available to any sender. The choice is between losing events and repeating them.

## Options

1. **At most once:** mark as done before sending. Simple, and loses events.
2. **At least once by holding a transaction open** during the request. A crash releases the lock at once. But a slow receiver then holds a database connection for its whole timeout, and a long transaction stops vacuum.
3. **At least once with a lease:** commit the claim, send without a transaction, then store the result. A crash is noticed when the lease runs out.

## Decision

Option 3. The lease is the delivery's timeout plus a grace period. Four rules make it safe:

- A result is stored only if `attempt_count` and the status still match the claim. A worker that comes back late cannot overwrite its successor.
- The attempt row is inserted with the claim. A request that a dead worker may have sent stays visible as `lost`.
- A lost attempt counts. A delivery that crashes its worker cannot be retried for ever.
- The `webhook-id` is the event's id and never changes, across retries, lost workers and manual replays.

## What receivers must do

Verify the signature, store the `webhook-id` with a unique constraint in the same transaction as the work, and answer 2xx quickly. Events can repeat and can arrive out of order.

## Costs

- After a crash a delivery waits for its lease: up to 25 seconds on the standard plan.
- A worker that is stuck for longer than the grace period causes a repeat, not only one that died.

## When to revisit

If recovery has to be faster, workers can renew short leases with a heartbeat. That costs an update per delivery per interval, which is not worth it for requests that end within 15 seconds.
