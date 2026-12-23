import type { Endpoint } from '@hookline/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { StateMessage } from '../ui/state-message.tsx';
import { useToast } from '../ui/toast.tsx';
import { EndpointCondition } from './endpoint-condition.tsx';
import styles from './endpoint-page.module.css';
import { EventTypeChecks } from './event-type-checks.tsx';
import { LatencyChart } from './latency-chart.tsx';
import { RECEIVER_DETAILS } from './receiver-names.ts';
import { ReceiverSelect } from './receiver-select.tsx';
import { SigningSecrets } from './signing-secrets.tsx';
import { useUpdateEndpoint } from './use-update-endpoint.ts';

export function EndpointPage(): ReactNode {
  const { id } = useParams();
  const { data, error, refetch } = useQuery(queries.endpoints);
  const endpoint = data?.find((candidate) => candidate.id === id);
  if (endpoint !== undefined) return <EndpointDetail key={endpoint.id} endpoint={endpoint} />;
  return (
    <section className={styles.page}>
      {data !== undefined ? (
        <StateMessage
          title="This endpoint does not exist"
          action={<Link to="/app/endpoints">See all endpoints</Link>}
        >
          It may have been deleted.
        </StateMessage>
      ) : error !== null ? (
        <StateMessage
          title="The endpoint did not load"
          action={<Button onClick={() => void refetch()}>Try again</Button>}
        >
          {error.message}
        </StateMessage>
      ) : (
        <p role="status">Loading the endpoint</p>
      )}
    </section>
  );
}

function EndpointDetail({ endpoint }: { endpoint: Endpoint }): ReactNode {
  const update = useUpdateEndpoint();
  const { data: overview } = useQuery(queries.overview('1h'));
  return (
    <div className={styles.columns}>
      <section className={styles.page}>
        <header className={styles.head}>
          <div>
            <h1>{endpoint.name}</h1>
            <p>
              <EndpointCondition endpoint={endpoint} />
            </p>
          </div>
          <Button onClick={() => update.mutate({ id: endpoint.id, change: { enabled: !endpoint.enabled } })}>
            {endpoint.enabled ? 'Switch off' : 'Switch on'}
          </Button>
        </header>

        <h2>Response time, last hour</h2>
        <LatencyChart overview={overview} endpointId={endpoint.id} />

        <BreakerNote endpoint={endpoint} />
        <p className={styles.links}>
          <Link to={`/app/deliveries?endpoint=${endpoint.id}`}>All its deliveries</Link>
          <Link to={`/app/dead-letters?endpoint=${endpoint.id}`}>Its dead letters</Link>
        </p>
      </section>

      <aside className={styles.settings} aria-label="Settings">
        <section>
          <h2>Address</h2>
          <p className={styles.url}>
            <code>{endpoint.url}</code>
          </p>
          {endpoint.receiver !== null && (
            <>
              <ReceiverSelect endpoint={endpoint} look="field" />
              <p className={styles.hint}>{RECEIVER_DETAILS[endpoint.receiver]}</p>
            </>
          )}
        </section>
        <section>
          <EventTypeChecks
            selected={endpoint.eventTypes}
            onChange={(eventTypes) => update.mutate({ id: endpoint.id, change: { eventTypes } })}
          />
        </section>
        <SigningSecrets endpoint={endpoint} />
        <DeleteEndpoint endpoint={endpoint} />
      </aside>
    </div>
  );
}

function BreakerNote({ endpoint }: { endpoint: Endpoint }): ReactNode {
  const { breaker } = endpoint;
  return (
    <section className={styles.breaker} data-state={breaker.state}>
      <h2>Circuit breaker</h2>
      <p>
        {breaker.state === 'closed'
          ? breaker.consecutiveFailures === 0
            ? 'Closed. After five failures in a row, Hookline pauses this endpoint, so waiting deliveries do not use up their attempts.'
            : `Closed, with ${breaker.consecutiveFailures} of 5 failures in a row.`
          : breaker.state === 'open'
            ? `Open after repeated failures, ${breaker.openCount === 1 ? 'for the first time' : `${breaker.openCount} times in a row`}. When the pause ends, one request tests the receiver. A success lets everything through; a failure makes the next pause longer.`
            : 'Half open. One request is testing the receiver now, and everything else waits for its result.'}
      </p>
    </section>
  );
}

function DeleteEndpoint({ endpoint }: { endpoint: Endpoint }): ReactNode {
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [isAsking, setIsAsking] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteEndpoint(endpoint.id),
    onSuccess: async () => {
      await navigate('/app/endpoints');
      client.setQueryData(queries.endpoints.queryKey, (endpoints) =>
        endpoints?.filter(({ id }) => id !== endpoint.id),
      );
    },
    onError: (error) => {
      setIsAsking(false);
      toast('failed', error.message);
    },
  });
  return (
    <section>
      <Button look="danger" onClick={() => setIsAsking(true)}>
        Delete the endpoint
      </Button>
      {isAsking && (
        <Dialog look="box" label="Delete the endpoint" onClose={() => setIsAsking(false)}>
          <div className={styles.confirm}>
            <h2>Delete {endpoint.name}?</h2>
            <p>Its deliveries, dead letters and signing secrets go with it. This cannot be undone.</p>
            <div>
              <Button look="quiet" onClick={() => setIsAsking(false)}>
                Keep it
              </Button>
              <Button look="danger" isBusy={remove.isPending} onClick={() => remove.mutate()}>
                Delete
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
