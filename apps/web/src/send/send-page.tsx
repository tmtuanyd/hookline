import { eventTypeSchema, type EventReceipt } from '@hookline/core';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { Snippet } from '../code/code-view.tsx';
import { AttemptLine } from '../deliveries/attempt-line.tsx';
import { describeStatus } from '../deliveries/describe-status.ts';
import { useOpenDelivery } from '../deliveries/use-open-delivery.ts';
import { useLiveStore } from '../live/live-provider.tsx';
import { Button } from '../ui/button.tsx';
import form from '../ui/form.module.css';
import { useNow } from '../ui/use-now.ts';
import { ApiKeys } from './api-keys.tsx';
import { FIRST_TYPE, formatSample, SAMPLES } from './samples.ts';
import styles from './send-page.module.css';
import { curlSnippet, sdkSnippet, VERIFY_SNIPPET } from './snippets.ts';

const SNIPPETS = { curl: 'cURL', sdk: 'TypeScript', verify: 'Verify a webhook' } as const;
type SnippetName = keyof typeof SNIPPETS;

export function SendPage(): ReactNode {
  const id = useId();
  const [type, setType] = useState(FIRST_TYPE);
  const [data, setData] = useState(() => formatSample(FIRST_TYPE));
  const [snippet, setSnippet] = useState<SnippetName>('curl');
  const client = useQueryClient();
  const send = useMutation({
    mutationFn: api.sendEvent,
    // The footer shows how much of the quota is used.
    onSettled: () => void client.invalidateQueries({ queryKey: queries.workspace.queryKey }),
  });

  const typeError = eventTypeSchema.safeParse(type).error?.issues[0]?.message ?? null;
  const parsed = parseData(data);
  const isValid = typeError === null && parsed.error === null;
  const baseUrl = window.location.origin;
  // While the payload is being edited it is often not valid JSON. The snippets then keep the sample.
  const snippetData = parsed.error === null ? data : formatSample(type);

  const changeType = (next: string): void => {
    // A payload that was not touched follows the type. One that was edited stays.
    if (data === formatSample(type) && next in SAMPLES) setData(formatSample(next));
    setType(next);
  };

  return (
    <div className={styles.columns}>
      <section className={styles.panel}>
        <h1>Send an event</h1>
        <form
          className={styles.form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (typeError === null && parsed.error === null && !send.isPending)
              send.mutate({ type, data: parsed.value });
          }}
        >
          <div className={form.field}>
            <label className={form.label} htmlFor={`${id}-type`}>
              Event type
            </label>
            <input
              id={`${id}-type`}
              className={form.input}
              list={`${id}-types`}
              value={type}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={typeError !== null}
              aria-describedby={`${id}-type-error`}
              onChange={(event) => changeType(event.target.value)}
            />
            <datalist id={`${id}-types`}>
              {Object.keys(SAMPLES).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <span id={`${id}-type-error`} className={form.error}>
              {typeError}
            </span>
          </div>
          <div className={form.field}>
            <label className={form.label} htmlFor={`${id}-data`}>
              Data
            </label>
            <textarea
              id={`${id}-data`}
              className={`${form.input} ${styles.editor}`}
              value={data}
              rows={11}
              spellCheck={false}
              aria-invalid={parsed.error !== null}
              aria-describedby={`${id}-data-error`}
              onChange={(event) => setData(event.target.value)}
            />
            <span id={`${id}-data-error`} className={form.error}>
              {parsed.error}
            </span>
          </div>
          <Button
            look="primary"
            type="submit"
            disabled={!isValid}
            isBusy={send.isPending}
            className={styles.send}
          >
            Send the event
          </Button>
        </form>
        {send.isError && (
          <p role="alert" className={form.error}>
            {send.error.message}
          </p>
        )}
        {send.data !== undefined && <Receipt key={send.data.id} receipt={send.data} />}
      </section>

      <div className={styles.side}>
        <section className={styles.panel}>
          <h2>Do it from your code</h2>
          <fieldset className={styles.tabs}>
            <legend className="visually-hidden">Language</legend>
            {(Object.keys(SNIPPETS) as SnippetName[]).map((name) => (
              <label key={name}>
                <input
                  type="radio"
                  name="snippet"
                  checked={snippet === name}
                  onChange={() => setSnippet(name)}
                />
                <span>{SNIPPETS[name]}</span>
              </label>
            ))}
          </fieldset>
          <Snippet
            label={SNIPPETS[snippet]}
            code={
              snippet === 'verify'
                ? VERIFY_SNIPPET
                : (snippet === 'curl' ? curlSnippet : sdkSnippet)(baseUrl, type, snippetData)
            }
          />
          <p className={styles.hint}>
            <a href="/docs" target="_blank" rel="noreferrer">
              API reference
            </a>{' '}
            with every request, response and error.
          </p>
        </section>
        <ApiKeys />
      </div>
    </div>
  );
}

function parseData(
  source: string,
): { value: null; error: string } | { value: Record<string, never>; error: null } {
  try {
    const value: unknown = JSON.parse(source);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return { value: value as Record<string, never>, error: null };
    }
    return { value: null, error: 'The data must be a JSON object' };
  } catch (error) {
    return {
      value: null,
      error: error instanceof Error ? `Not valid JSON: ${error.message}` : 'Not valid JSON',
    };
  }
}

/** Follows the deliveries of the event that was just sent. */
function Receipt({ receipt }: { receipt: EventReceipt }): ReactNode {
  const openDelivery = useOpenDelivery();
  const { data: endpoints } = useQuery(queries.endpoints);
  const names = new Map(endpoints?.map((endpoint) => [endpoint.id, endpoint.name]));
  const now = useNow(1_000, useLiveStore().now);
  // Live messages refresh these queries, because each one is keyed by its delivery.
  const deliveries = useQueries({ queries: receipt.deliveries.map(({ id }) => queries.delivery(id)) });

  return (
    <section className={styles.receipt} aria-live="polite">
      <h2>
        {receipt.deliveries.length === 0
          ? 'Stored, but no endpoint wants this event type'
          : `Accepted for ${receipt.deliveries.length === 1 ? 'one endpoint' : `${receipt.deliveries.length} endpoints`}`}
      </h2>
      <ul>
        {receipt.deliveries.map(({ id, endpointId }, index) => {
          const delivery = deliveries[index]?.data;
          return (
            <li key={id}>
              <button type="button" onClick={() => openDelivery(id)}>
                <strong>{names.get(endpointId) ?? endpointId}</strong>
                {delivery !== undefined && <AttemptLine delivery={delivery} />}
                <span>{delivery === undefined ? 'In the queue' : describeStatus(delivery, now)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
