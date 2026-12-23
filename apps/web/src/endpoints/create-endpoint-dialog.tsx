import { createEndpointSchema, RECEIVER_BEHAVIOURS, type CreateEndpoint } from '@hookline/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiRequestError } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { Button } from '../ui/button.tsx';
import { Dialog } from '../ui/dialog.tsx';
import form from '../ui/form.module.css';
import styles from './create-endpoint-dialog.module.css';
import { EventTypeChecks } from './event-type-checks.tsx';
import { RECEIVER_DETAILS, RECEIVER_NAMES } from './receiver-names.ts';

type Errors = Partial<Record<string, string>>;

export function CreateEndpointDialog({
  isExternalAllowed,
  onClose,
}: {
  isExternalAllowed: boolean;
  onClose: () => void;
}): ReactNode {
  const client = useQueryClient();
  const navigate = useNavigate();
  const id = useId();
  const [target, setTarget] = useState<CreateEndpoint['target']>('receiver');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [receiver, setReceiver] = useState<(typeof RECEIVER_BEHAVIOURS)[number]>('healthy');
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [errors, setErrors] = useState<Errors>({});

  const create = useMutation({
    mutationFn: api.createEndpoint,
    onSuccess: async (endpoint) => {
      client.setQueryData(queries.endpoints.queryKey, (endpoints) => [...(endpoints ?? []), endpoint]);
      await navigate(`/app/endpoints/${endpoint.id}`);
    },
    onError: (error) => {
      const details = error instanceof ApiRequestError ? error.details : [];
      setErrors(
        details.length === 0
          ? { form: error.message }
          : Object.fromEntries(details.map(({ path, message }) => [path, message])),
      );
    },
  });

  const submit = (): void => {
    const parsed = createEndpointSchema.safeParse(
      target === 'receiver' ? { target, name, receiver, eventTypes } : { target, name, url, eventTypes },
    );
    if (parsed.success) {
      setErrors({});
      create.mutate(parsed.data);
    } else {
      setErrors(
        Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join('.'), issue.message])),
      );
    }
  };

  return (
    <Dialog look="box" label="Add an endpoint" onClose={onClose}>
      <form
        className={styles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!create.isPending) submit();
        }}
      >
        <h2>Add an endpoint</h2>
        <div className={form.field}>
          <label className={form.label} htmlFor={`${id}-name`}>
            Name
          </label>
          <input
            id={`${id}-name`}
            className={form.input}
            value={name}
            maxLength={60}
            autoComplete="off"
            aria-invalid={errors['name'] !== undefined}
            aria-describedby={`${id}-name-error`}
            onChange={(event) => setName(event.target.value)}
          />
          <span id={`${id}-name-error`} className={form.error}>
            {errors['name']}
          </span>
        </div>

        {isExternalAllowed ? (
          <fieldset className={form.checks}>
            <legend className={form.label}>Send to</legend>
            {(['receiver', 'external'] as const).map((option) => (
              <label key={option} className={form.check}>
                <input
                  type="radio"
                  name="target"
                  checked={target === option}
                  onChange={() => setTarget(option)}
                />
                {option === 'receiver' ? 'A built-in test receiver' : 'My own address'}
              </label>
            ))}
          </fieldset>
        ) : (
          <p className={form.hint}>
            On this server, endpoints can only be built-in test receivers. Sending to any address would let
            strangers use it to call other people’s servers.
          </p>
        )}

        {target === 'receiver' ? (
          <div className={form.field}>
            <label className={form.label} htmlFor={`${id}-receiver`}>
              How the test receiver behaves
            </label>
            <select
              id={`${id}-receiver`}
              className={form.select}
              value={receiver}
              onChange={(event) =>
                setReceiver(RECEIVER_BEHAVIOURS.find((option) => option === event.target.value) ?? 'healthy')
              }
            >
              {RECEIVER_BEHAVIOURS.map((behaviour) => (
                <option key={behaviour} value={behaviour}>
                  {RECEIVER_NAMES[behaviour]}
                </option>
              ))}
            </select>
            <span className={form.hint}>{RECEIVER_DETAILS[receiver]}</span>
          </div>
        ) : (
          <div className={form.field}>
            <label className={form.label} htmlFor={`${id}-url`}>
              Address
            </label>
            <input
              id={`${id}-url`}
              className={form.input}
              type="url"
              placeholder="https://"
              value={url}
              aria-invalid={errors['url'] !== undefined}
              aria-describedby={`${id}-url-error`}
              onChange={(event) => setUrl(event.target.value)}
            />
            <span id={`${id}-url-error`} className={form.error}>
              {errors['url']}
            </span>
          </div>
        )}
        <EventTypeChecks selected={eventTypes} onChange={setEventTypes} />
        {errors['form'] !== undefined && (
          <p role="alert" className={form.error}>
            {errors['form']}
          </p>
        )}
        <div className={styles.actions}>
          <Button look="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button look="primary" type="submit" isBusy={create.isPending}>
            Add the endpoint
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
