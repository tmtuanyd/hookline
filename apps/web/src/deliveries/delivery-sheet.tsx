import type { DeliveryDetail } from '@hookline/core';
import { useQuery } from '@tanstack/react-query';
import { useId, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { queries } from '../api/queries.ts';
import { useLiveStore } from '../live/live-provider.tsx';
import { Button } from '../ui/button.tsx';
import { CopyButton } from '../ui/copy-button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { formatFullTime, plural } from '../ui/format.ts';
import { StateMessage } from '../ui/state-message.tsx';
import { useNow } from '../ui/use-now.ts';
import { AttemptPanel } from './attempt-panel.tsx';
import { AttemptTimeline } from './attempt-timeline.tsx';
import styles from './delivery-sheet.module.css';
import { describeStatus } from './describe-status.ts';
import { useCloseDelivery } from './use-open-delivery.ts';
import { useReplay } from './use-replay.ts';

/** Shows the delivery named in the address, on top of whatever page is open. */
export function DeliverySheet(): ReactNode {
  const [params] = useSearchParams();
  const id = params.get('delivery');
  const close = useCloseDelivery();
  if (id === null) return null;
  return (
    <Dialog look="sheet" label="Delivery" onClose={close}>
      <Content key={id} id={id} onClose={close} />
    </Dialog>
  );
}

function Content({ id, onClose }: { id: string; onClose: () => void }): ReactNode {
  const { data, error, refetch } = useQuery(queries.delivery(id));
  const closeButton = (
    <Button look="quiet" onClick={onClose}>
      Close
    </Button>
  );
  if (data !== undefined) return <Detail delivery={data} closeButton={closeButton} />;
  return (
    <div className={styles.sheet}>
      <header className={styles.top}>
        <span />
        {closeButton}
      </header>
      {error === null ? (
        <p className={styles.nothing} role="status">
          Loading the delivery
        </p>
      ) : (
        <StateMessage
          title="This delivery did not load"
          action={<Button onClick={() => void refetch()}>Try again</Button>}
        >
          {error.message}
        </StateMessage>
      )}
    </div>
  );
}

function Detail({ delivery, closeButton }: { delivery: DeliveryDetail; closeButton: ReactNode }): ReactNode {
  const [params, setParams] = useSearchParams();
  const now = useNow(1_000, useLiveStore().now);
  const replay = useReplay();
  const panelId = useId();
  const requested = Number(params.get('attempt'));
  const attempt =
    delivery.attempts.find((candidate) => candidate.number === requested) ?? delivery.attempts.at(-1);
  const isDone = delivery.status === 'succeeded' || delivery.status === 'dead';

  const selectAttempt = (number: number): void =>
    setParams(
      (current) => {
        current.set('attempt', String(number));
        return current;
      },
      { replace: true, preventScrollReset: true },
    );

  return (
    <div className={styles.sheet}>
      <header className={styles.top}>
        <div className={styles.title}>
          <h2>{delivery.eventType}</h2>
          <p>
            to <Link to={`/app/endpoints/${delivery.endpointId}`}>{delivery.endpointName}</Link>
            {delivery.simulated && <span className={styles.simulated}>Simulated event</span>}
          </p>
        </div>
        <Button
          look={delivery.status === 'dead' ? 'primary' : 'plain'}
          disabled={!isDone}
          isBusy={replay.isPending}
          onClick={() => replay.mutate({ ids: [delivery.id] })}
        >
          Replay
        </Button>
        {closeButton}
      </header>

      <p className={styles.status} data-status={delivery.status} role="status">
        {describeStatus(delivery, now)}
        {delivery.status === 'pending' && `, ${plural(delivery.attemptsLeft, 'attempt')} left`}
      </p>
      {delivery.heldUntil !== null && (
        <p className={styles.held}>
          The endpoint keeps failing, so Hookline has paused it. This delivery waits behind the pause and
          loses no attempts.
        </p>
      )}

      {attempt === undefined ? (
        <p className={styles.nothing}>
          No attempt yet. A worker takes the delivery as soon as the endpoint has room.
        </p>
      ) : (
        <>
          <AttemptTimeline
            attempts={delivery.attempts}
            plannedAt={delivery.status === 'pending' ? delivery.nextAttemptAt : null}
            selected={attempt.number}
            onSelect={selectAttempt}
            panelId={panelId}
          />
          <AttemptPanel id={panelId} delivery={delivery} attempt={attempt} />
        </>
      )}

      {delivery.receiverLog !== null && (
        <ReceiverLog {...delivery.receiverLog} isDead={delivery.status === 'dead'} />
      )}
      <dl className={styles.facts}>
        <div>
          <dt>Delivery</dt>
          <dd>
            <code>{delivery.id}</code> <CopyButton text={delivery.id} />
          </dd>
        </div>
        <div>
          <dt>Event</dt>
          <dd>
            <code>{delivery.eventId}</code> <CopyButton text={delivery.eventId} />
          </dd>
        </div>
        <div>
          <dt>Received</dt>
          <dd>{formatFullTime(delivery.createdAt)}</dd>
        </div>
      </dl>
    </div>
  );
}

function ReceiverLog({
  requestsAccepted,
  timesProcessed,
  isDead,
}: {
  requestsAccepted: number;
  timesProcessed: number;
  isDead: boolean;
}): ReactNode {
  return (
    <section className={styles.log}>
      <h3>What the test receiver recorded</h3>
      <p>
        {requestsAccepted === 0
          ? `It ${isDead ? 'never accepted this event' : 'has not accepted this event yet'}.`
          : `It accepted the event ${requestsAccepted === 1 ? 'once' : `${requestsAccepted} times`} and processed it ${timesProcessed === 1 ? 'once' : `${timesProcessed} times`}.`}
        {requestsAccepted > timesProcessed &&
          timesProcessed > 0 &&
          ' It recognised the repeats by their webhook-id.'}
      </p>
    </section>
  );
}
