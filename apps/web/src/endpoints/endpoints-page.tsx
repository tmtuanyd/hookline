import type { Endpoint, Stats } from '@hookline/core';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { queries } from '../api/queries.ts';
import { Button } from '../ui/button.tsx';
import { formatPercent } from '../ui/format.ts';
import { StateMessage } from '../ui/state-message.tsx';
import { CreateEndpointDialog } from './create-endpoint-dialog.tsx';
import { EndpointCondition } from './endpoint-condition.tsx';
import styles from './endpoints-page.module.css';
import { RECEIVER_NAMES } from './receiver-names.ts';

export function EndpointsPage(): ReactNode {
  const endpoints = useQuery(queries.endpoints);
  const { data: overview } = useQuery(queries.overview('1h'));
  const { data: workspace } = useQuery(queries.workspace);
  const [isCreating, setIsCreating] = useState(false);
  const stats = new Map(overview?.lanes.map((lane) => [lane.endpointId, lane.stats]));
  const isFull = workspace !== undefined && (endpoints.data?.length ?? 0) >= workspace.maxEndpoints;

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <div>
          <h1>Endpoints</h1>
          <p>Every event goes to each endpoint that wants its type.</p>
        </div>
        <Button look="plain" disabled={isFull} onClick={() => setIsCreating(true)}>
          {isFull ? `Limit of ${workspace.maxEndpoints} reached` : 'Add an endpoint'}
        </Button>
      </header>
      {endpoints.data === undefined ? (
        endpoints.isError ? (
          <StateMessage
            title="The endpoints did not load"
            action={<Button onClick={() => void endpoints.refetch()}>Try again</Button>}
          >
            {endpoints.error.message}
          </StateMessage>
        ) : (
          <p className={styles.loading} role="status">
            Loading the endpoints
          </p>
        )
      ) : endpoints.data.length === 0 ? (
        <StateMessage
          title="No endpoints"
          action={
            <Button look="primary" onClick={() => setIsCreating(true)}>
              Add an endpoint
            </Button>
          }
        >
          Events are stored, but there is nowhere to deliver them.
        </StateMessage>
      ) : (
        <ul>
          {endpoints.data.map((endpoint) => (
            <EndpointRow key={endpoint.id} endpoint={endpoint} stats={stats.get(endpoint.id)} />
          ))}
        </ul>
      )}
      {isCreating && workspace !== undefined && (
        <CreateEndpointDialog
          isExternalAllowed={workspace.externalEndpointsAllowed}
          onClose={() => setIsCreating(false)}
        />
      )}
    </section>
  );
}

function EndpointRow({ endpoint, stats }: { endpoint: Endpoint; stats: Stats | undefined }): ReactNode {
  return (
    <li>
      <Link to={endpoint.id} className={styles.row} data-off={!endpoint.enabled || undefined}>
        <span className={styles.name}>
          <strong>{endpoint.name}</strong>
          <span>
            {endpoint.receiver === null
              ? endpoint.url
              : `Test receiver: ${RECEIVER_NAMES[endpoint.receiver].toLowerCase()}`}
          </span>
        </span>
        <span className={styles.types}>
          {endpoint.eventTypes.length === 0 ? 'All events' : endpoint.eventTypes.join(', ')}
        </span>
        <span className={styles.condition}>
          <EndpointCondition endpoint={endpoint} />
        </span>
        <span className={styles.success}>
          {stats === undefined ? '–' : formatPercent(stats.succeeded, stats.attempts)}
          <small>last hour</small>
        </span>
      </Link>
    </li>
  );
}
