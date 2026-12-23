# Technical tasks

The work as it was cut, with its real status. **Done** means the acceptance criteria hold and the evidence exists. **Partly** says what is missing.

## Backend

### BE-1 Accept an event exactly once per idempotency key

**Goal:** a sender can repeat a request after a lost answer without creating a second event.
**Accepted when:** twenty simultaneous requests with one key create one event · the same key with other content answers 422 · the event and all its deliveries are stored in one transaction.
**Verified by:** `api.test.ts`, "duplicate events". **Status:** done.

### BE-2 A queue in Postgres that several workers can share

**Goal:** claim due work without double claims, without waiting for each other, and within a limit per endpoint.
**Accepted when:** no delivery is claimed twice · the limit holds for claims at the same moment · a long backlog of one endpoint does not delay another.
**Verified by:** `queue.test.ts`, "claiming"; removing the endpoint lock makes it fail. Load test with 1, 2 and 4 workers. **Status:** done.

### BE-3 Survive a worker that dies

**Goal:** no accepted event is lost, and an uncertain attempt stays visible.
**Accepted when:** after `SIGKILL` during a request another worker sends the event with the same `webhook-id` · a late result cannot overwrite a newer one · a delivery that always kills its worker ends as dead.
**Verified by:** `worker-process.test.ts` with real processes, `queue.test.ts`, "leases". **Status:** done.

### BE-4 Stop without breaking requests

**Goal:** a deployment repeats no delivery that could have finished.
**Accepted when:** on `SIGTERM` the worker claims nothing more, finishes what is running, stores the results and exits with 0 · after the grace period it leaves the rest to the lease.
**Verified by:** `worker-process.test.ts`. **Status:** done.

### BE-5 Retry, pause and give up

**Goal:** be patient with a receiver that is down and do not make it worse.
**Accepted when:** waits grow with jitter and respect `Retry-After` up to our maximum · five failures in a row pause the endpoint without spending attempts · one test request decides whether it opens · 410 switches the endpoint off.
**Verified by:** `retry.test.ts`, `breaker.test.ts`, `queue.test.ts`. **Status:** done.

### BE-6 Sign and rotate

**Goal:** receivers can verify with any Standard Webhooks library and change secrets without downtime.
**Accepted when:** the official library accepts our signatures and we accept its own · both secrets sign during the overlap · secrets are encrypted at rest and do not open under another endpoint.
**Verified by:** `signature.test.ts`, `crypto.test.ts`, `end-to-end.test.ts`. **Status:** done. Rotating the encryption key itself is not built.

### BE-7 Call addresses that strangers chose

**Goal:** a customer's URL can never reach our network.
**Accepted when:** private, link-local, mapped and translated addresses are refused, in the URL and in DNS answers · a name that changes its answer is caught · redirects are not followed · body, headers and time are limited.
**Verified by:** `address-policy.test.ts`, `webhook-client.test.ts`. **Status:** done.

### BE-8 Keep tenants apart

**Goal:** no route shows or changes another workspace's data.
**Accepted when:** every route with an id answers 404 for a foreign one · a new route cannot skip the test · the database refuses mixed rows.
**Verified by:** `api.test.ts`, "tenant isolation", which reads its list of routes from the OpenAPI document. **Status:** done.

### BE-9 Live stream without gaps

**Goal:** a browser that was away sees what it missed.
**Accepted when:** a reconnect delivers the changes since the last id · a long gap, or a lost bus, tells the browser to start over · a workspace receives only its own changes · Redis and `NOTIFY` behave the same.
**Verified by:** `live.test.ts`, `adapters.test.ts` against both. **Status:** done.

### BE-10 See what happened

**Goal:** follow one event from the request to the last attempt.
**Accepted when:** one trace spans API, queue wait and each attempt · logs are structured and carry a request id · health and readiness are separate.
**Verified by:** `tracing.test.ts`; readiness was checked by hand against an empty and a half-migrated database. **Status:** partly. No metrics endpoint and no alerts.

### BE-11 Packaging and infrastructure

**Goal:** the same two images run locally, in CI and on AWS.
**Accepted when:** the images build and pass the browser tests · CI is green · the Terraform plan is reviewed and applied.
**Verified by:** `docker compose config`, `terraform validate`, and the Dockerfile's steps run by hand. **Status:** partly. Written and statically checked only. No image was built, CI has not run, nothing was deployed.

## Frontend

### FE-1 A board where a retry is obvious

**Goal:** see at a glance what is failing, what waits and when it will be tried again.
**Accepted when:** each attempt is a mark on a time axis · an arc joins it to the next try, dashed if that is still ahead · paused endpoints are shaded until the pause ends · outcomes differ by shape as well as colour.
**Verified by:** `lane-model.test.ts`, screenshots in both themes and sizes. **Status:** done.

### FE-2 Move with time without rendering with time

**Goal:** a board that glides and leaves the processor alone.
**Accepted when:** nothing runs per frame in JavaScript · React renders only when data changes · freezing, resizing and reduced motion work.
**Verified by:** `npm run measure:web`: 0.6% of the main thread over ten seconds. **Status:** done.

### FE-3 A connection that keeps its place

**Goal:** sleep, network changes and restarts lose nothing, and the page says what is going on.
**Accepted when:** a silent connection is replaced after 25 seconds · the new one continues from the last id · repeated and late messages do no harm · the wrong clock of a computer does not shift the board.
**Verified by:** `connection.test.ts`, `attempts.test.ts`; in the browser with API and worker stopped and started. **Status:** done.

### FE-4 One delivery, fully explained

**Goal:** answer "what did you send and what did we say?" without asking support.
**Accepted when:** the timeline shows each attempt and the waits to scale · request, response, headers and signature can be read and copied · each outcome is explained in words.
**Verified by:** `timeline-layout.test.ts`, `json-lines.test.ts`, browser test. **Status:** done.

### FE-5 Replay that feels immediate and stays honest

**Goal:** repeat one, several or all dead letters.
**Accepted when:** the rows change at once · they return to what they were if the server refuses, with the reason · a second click cannot send twice.
**Verified by:** browser test; rollback by hand with a forced error. **Status:** done. The rollback has no automated test.

### FE-6 Long lists and shareable addresses

**Goal:** thousands of deliveries without slowing down, and links that open what the sender saw.
**Accepted when:** only visible rows are in the page · new deliveries do not move what someone is reading · filters and the open delivery are in the address and work with Back.
**Verified by:** about 35 rows in the page at position 713, browser test "keeps filters and the open delivery in the address". **Status:** done.

### FE-7 Speed as a budget

**Goal:** a first visit on a slow phone is usable, and stays so.
**Accepted when:** CI fails if a bundle outgrows its budget · largest paint below 2.5 s and layout shift below 0.1 on the simulated phone.
**Verified by:** `npm run check:bundle`, `npm run measure:web`. [Before and after](quality.md#dashboard). **Status:** done. The paint times are measured by hand, not in CI.

### FE-8 Usable by everyone

**Goal:** keyboard, small screens, both themes, less motion.
**Accepted when:** WCAG 2.2 AA holds.
**Verified by:** axe-core on eight screens in four variants, keyboard runs, focus checks. **Status:** partly. No test with a screen reader.
