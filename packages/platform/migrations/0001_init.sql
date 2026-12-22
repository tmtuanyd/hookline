-- Ids are ULIDs with a type prefix (evt_..., dlv_...). They sort by creation
-- time, so "newest first" and cursor pagination need no extra column.

create table workspaces (
  id               text primary key,
  name             text not null,
  plan             text not null check (plan in ('demo', 'standard')),
  -- SHA-256 of the browser session token. Null for workspaces without a dashboard visitor.
  session_hash     bytea unique,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz,
  event_quota      integer,
  events_used      integer not null default 0,
  -- Simulated traffic: the worker sends the next sample event when traffic_next_at has passed.
  traffic_enabled  boolean not null default false,
  traffic_next_at  timestamptz not null default now(),
  traffic_sent     integer not null default 0,
  -- Refreshed while a dashboard is connected. Live messages are only published when somebody is watching.
  last_seen_at     timestamptz
);
create index workspaces_expiry on workspaces (expires_at) where expires_at is not null;
create index workspaces_traffic on workspaces (traffic_next_at) where traffic_enabled;

create table api_keys (
  id            text primary key,
  workspace_id  text not null references workspaces on delete cascade,
  name          text not null,
  prefix        text not null,
  key_hash      bytea not null unique,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index api_keys_workspace on api_keys (workspace_id);

create table endpoints (
  id                   text primary key,
  workspace_id         text not null references workspaces on delete cascade,
  name                 text not null,
  -- Exactly one of these: an address supplied by the customer, or a built-in test receiver.
  external_url         text,
  receiver             text check (receiver in ('healthy', 'flaky', 'slow', 'recovering', 'failing', 'timeout')),
  receiver_changed_at  timestamptz not null default now(),
  -- Empty means every event type.
  event_types          text[] not null default '{}',
  enabled              boolean not null default true,
  disabled_reason      text check (disabled_reason in ('manual', 'gone')),
  created_at           timestamptz not null default now(),
  -- Orders endpoints in the claim, so each one with due work gets its turn.
  last_polled_at       timestamptz not null default '-infinity',

  breaker_state         text not null default 'closed' check (breaker_state in ('closed', 'open', 'half_open')),
  consecutive_failures  integer not null default 0,
  open_until            timestamptz,
  open_count            integer not null default 0,

  check ((external_url is null) <> (receiver is null)),
  check (enabled = (disabled_reason is null)),
  check ((breaker_state = 'open') = (open_until is not null)),
  -- The target of the composite foreign keys below.
  unique (workspace_id, id)
);

create table endpoint_secrets (
  id           text primary key,
  endpoint_id  text not null references endpoints on delete cascade,
  -- AES-256-GCM. The plain secret is needed to sign, so it cannot be hashed.
  ciphertext   bytea not null,
  created_at   timestamptz not null default now(),
  -- Null for the current secret; set when a rotation starts.
  expires_at   timestamptz
);
create unique index endpoint_secrets_current on endpoint_secrets (endpoint_id) where expires_at is null;
create index endpoint_secrets_endpoint on endpoint_secrets (endpoint_id);

create table events (
  id               text primary key,
  workspace_id     text not null references workspaces on delete cascade,
  type             text not null,
  -- The exact text that is signed and sent. Not jsonb: that would reorder keys
  -- and change the signed bytes.
  body             text not null,
  idempotency_key  text,
  request_hash     bytea,
  simulated        boolean not null default false,
  -- W3C trace context of the request that created the event, continued by the worker.
  traceparent      text,
  created_at       timestamptz not null default now(),
  unique (workspace_id, idempotency_key),
  unique (workspace_id, id)
);

-- A delivery is one event for one endpoint. The row is also the queue entry.
create table deliveries (
  id                text primary key,
  workspace_id      text not null,
  event_id          text not null,
  endpoint_id       text not null,
  status            text not null default 'pending' check (status in ('pending', 'delivering', 'succeeded', 'dead')),
  dead_reason       text check (dead_reason in ('exhausted', 'blocked', 'endpoint_gone', 'expired')),
  -- Counts every attempt ever made. Together with status it is the fencing token
  -- for a claim: a result is only accepted from the attempt that is current.
  attempt_count     integer not null default 0,
  attempts_left     integer not null check (attempts_left >= 0),
  -- What caused the next attempt.
  next_trigger      text not null default 'first' check (next_trigger in ('first', 'retry', 'replay')),
  next_attempt_at   timestamptz not null default now(),
  lease_expires_at  timestamptz,
  -- Give up after this moment, even with attempts left.
  expires_at        timestamptz not null,
  created_at        timestamptz not null default now(),
  finished_at       timestamptz,

  check ((status = 'dead') = (dead_reason is not null)),
  check ((status = 'delivering') = (lease_expires_at is not null)),
  check ((status in ('succeeded', 'dead')) = (finished_at is not null)),
  -- Composite keys make a delivery that mixes two tenants impossible to store.
  foreign key (workspace_id, event_id) references events (workspace_id, id) on delete cascade,
  foreign key (workspace_id, endpoint_id) references endpoints (workspace_id, id) on delete cascade,
  unique (event_id, endpoint_id)
);
-- The claim: due work for one endpoint, oldest first.
create index deliveries_due on deliveries (endpoint_id, next_attempt_at) where status = 'pending';
-- Counting what is in flight per endpoint, and finding expired leases.
create index deliveries_leased on deliveries (endpoint_id, lease_expires_at) where status = 'delivering';
-- The dashboard list, unfiltered and by status. Both page backwards by id.
create index deliveries_list on deliveries (workspace_id, id desc);
create index deliveries_by_status on deliveries (workspace_id, status, id desc);
-- Foreign key cascade, and the list filtered by endpoint.
create index deliveries_by_endpoint on deliveries (endpoint_id, id desc);

-- One row per HTTP request, inserted when the delivery is claimed and completed
-- afterwards, so a request that a crashed worker sent stays visible.
create table attempts (
  delivery_id         text not null references deliveries on delete cascade,
  number              integer not null,
  workspace_id        text not null,
  endpoint_id         text not null,
  trigger             text not null check (trigger in ('first', 'retry', 'replay')),
  outcome             text not null default 'in_flight' check (outcome in
                        ('in_flight', 'succeeded', 'http_error', 'timeout', 'network_error', 'blocked', 'lost')),
  started_at          timestamptz not null default clock_timestamp(),
  duration_ms         integer,
  status_code         integer,
  error               text,
  retry_at            timestamptz,
  request_url         text,
  request_headers     jsonb,
  response_headers    jsonb,
  response_body       text,
  response_truncated  boolean not null default false,
  worker_id           text not null,
  trace_id            text,
  primary key (delivery_id, number)
);
-- Metrics and gap recovery both read a workspace by time.
create index attempts_by_time on attempts (workspace_id, started_at);

-- What the built-in receivers remember, to show the receiver's half of
-- at-least-once delivery: accept repeats, process once.
create table receiver_log (
  endpoint_id        text not null references endpoints on delete cascade,
  webhook_id         text not null,
  requests_accepted  integer not null default 1,
  first_accepted_at  timestamptz not null default now(),
  primary key (endpoint_id, webhook_id)
);

create table workers (
  id            text primary key,
  started_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  in_flight     integer not null default 0
);
