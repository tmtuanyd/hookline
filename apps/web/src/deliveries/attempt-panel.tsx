import type { AttemptDetail, DeliveryDetail } from '@hookline/core';
import { useState, type ReactNode } from 'react';
import { BodyView } from '../code/code-view.tsx';
import { describeOutcome, formatDuration, formatFullTime } from '../ui/format.ts';
import styles from './delivery-sheet.module.css';
import { explainAttempt } from './explain-attempt.ts';

/** One attempt: what was sent, what came back, and what it means. */
export function AttemptPanel({
  id,
  delivery,
  attempt,
}: {
  id: string;
  delivery: DeliveryDetail;
  attempt: AttemptDetail;
}): ReactNode {
  const [side, setSide] = useState<'response' | 'request'>('response');
  const previous = delivery.attempts[delivery.attempts.indexOf(attempt) - 1];
  return (
    <div id={id} role="tabpanel" aria-label={`Attempt ${attempt.number}`} className={styles.attempt}>
      <h3>
        Attempt {attempt.number}: {describeOutcome(attempt).toLowerCase()}
      </h3>
      <p className={styles.explanation}>{explainAttempt(attempt, delivery)}</p>

      <fieldset className={styles.sides}>
        <legend className="visually-hidden">Show</legend>
        {(['response', 'request'] as const).map((name) => (
          <label key={name}>
            <input type="radio" name="side" checked={side === name} onChange={() => setSide(name)} />
            <span>{name === 'response' ? 'Response' : 'Request'}</span>
          </label>
        ))}
      </fieldset>

      {side === 'request' ? (
        <>
          <p className={styles.address}>
            <code>POST {attempt.requestUrl ?? 'not sent'}</code>
          </p>
          <BodyView body={delivery.body} label="Request body" />
          <Headers headers={attempt.requestHeaders} previous={previous?.requestHeaders ?? null} />
        </>
      ) : attempt.responseHeaders === null && attempt.responseBody === null ? (
        <p className={styles.nothing}>
          {attempt.outcome === 'in_flight' ? 'No response yet.' : 'There was no response to show.'}
        </p>
      ) : (
        <>
          {attempt.responseBody === null || attempt.responseBody === '' ? (
            <p className={styles.nothing}>The response had no body.</p>
          ) : (
            <BodyView body={attempt.responseBody} label="Response body" />
          )}
          {attempt.responseTruncated && (
            <p className={styles.note}>Hookline stores only the start of a long response.</p>
          )}
          <Headers headers={attempt.responseHeaders} previous={null} />
        </>
      )}

      <dl className={styles.facts}>
        <div>
          <dt>Started</dt>
          <dd>{formatFullTime(attempt.startedAt)}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{attempt.durationMs === null ? 'not known' : formatDuration(attempt.durationMs)}</dd>
        </div>
        <div>
          <dt>Cause</dt>
          <dd>
            {{ first: 'New event', retry: 'Automatic retry', replay: 'Replayed by hand' }[attempt.trigger]}
          </dd>
        </div>
        <div>
          <dt>Worker</dt>
          <dd>
            <code>{attempt.workerId}</code>
          </dd>
        </div>
        {attempt.traceId !== null && (
          <div>
            <dt>Trace</dt>
            <dd>
              <code>{attempt.traceId}</code>
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** Marks what differs from the attempt before: the id must stay the same, the time and signature must not. */
function Headers({
  headers,
  previous,
}: {
  headers: Record<string, string> | null;
  previous: Record<string, string> | null;
}): ReactNode {
  if (headers === null) return null;
  const entries = Object.entries(headers);
  const hasChanges = previous !== null && entries.some(([name, value]) => previous[name] !== value);
  return (
    <section className={styles.headers}>
      <h4>Headers</h4>
      <dl>
        {entries.map(([name, value]) => {
          const isNew = previous !== null && previous[name] !== value;
          return (
            <div key={name} data-changed={isNew || undefined}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          );
        })}
      </dl>
      {hasChanges && (
        <p className={styles.note}>
          Marked headers are new since the attempt before. The <code>webhook-id</code> never changes, so the
          receiver can recognise a repeat.
        </p>
      )}
    </section>
  );
}
