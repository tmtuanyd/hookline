import type { CreatedApiKey } from '@hookline/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { Button } from '../ui/button.tsx';
import { CopyButton } from '../ui/copy-button.tsx';
import form from '../ui/form.module.css';
import { formatFullTime } from '../ui/format.ts';
import styles from './send-page.module.css';

export function ApiKeys(): ReactNode {
  const client = useQueryClient();
  const keys = useQuery(queries.apiKeys);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const refresh = (): void => void client.invalidateQueries({ queryKey: queries.apiKeys.queryKey });

  const create = useMutation({
    mutationFn: api.createApiKey,
    onSuccess: (key) => {
      setCreated(key);
      setName('');
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: api.revokeApiKey,
    onSuccess: (_, id) => {
      setCreated((current) => (current?.id === id ? null : current));
      refresh();
    },
  });
  const error = create.error ?? revoke.error ?? keys.error;

  return (
    <section className={styles.panel}>
      <h2>API keys</h2>
      {created !== null && (
        <div className={styles.created} role="status">
          <p>Copy the key now. Hookline stores only its hash and cannot show it again.</p>
          <div>
            <code>{created.key}</code>
            <CopyButton text={created.key} />
          </div>
        </div>
      )}
      <ul className={styles.keys}>
        {keys.data?.map((key) => (
          <li key={key.id}>
            <span>
              <strong>{key.name}</strong>
              <small>
                <code>{key.prefix}…</code>{' '}
                {key.lastUsedAt === null ? 'never used' : `last used ${formatFullTime(key.lastUsedAt)}`}
              </small>
            </span>
            <Button look="quiet" onClick={() => revoke.mutate(key.id)} aria-label={`Revoke ${key.name}`}>
              Revoke
            </Button>
          </li>
        ))}
        {keys.data?.length === 0 && <li className={styles.hint}>No keys yet. Create one to call the API.</li>}
      </ul>
      <form
        className={styles.newKey}
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== '' && !create.isPending) create.mutate(name);
        }}
      >
        <input
          className={form.input}
          aria-label="Name of the new key"
          placeholder="Name, such as staging"
          value={name}
          maxLength={40}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={name.trim() === ''} isBusy={create.isPending}>
          Create a key
        </Button>
      </form>
      {error !== null && (
        <p role="alert" className={form.error}>
          {error.message}
        </p>
      )}
    </section>
  );
}
