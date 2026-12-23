import type { Endpoint } from '@hookline/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { Button } from '../ui/button.tsx';
import { CopyButton } from '../ui/copy-button.tsx';
import { formatFullTime } from '../ui/format.ts';
import { useToast } from '../ui/toast.tsx';
import styles from './endpoint-page.module.css';

const OVERLAP_SECONDS = 10 * 60;

/** Secrets stay out of the endpoint list and are fetched only when someone asks to see them. */
export function SigningSecrets({ endpoint }: { endpoint: Endpoint }): ReactNode {
  const client = useQueryClient();
  const toast = useToast();
  const [isShown, setIsShown] = useState(false);
  const revealed = useQuery({ ...queries.endpointSecrets(endpoint.id), enabled: isShown });
  const rotate = useMutation({
    mutationFn: () => api.rotateSecret(endpoint.id, OVERLAP_SECONDS),
    onSuccess: (saved) => {
      client.setQueryData(queries.endpoints.queryKey, (endpoints) =>
        endpoints?.map((other) => (other.id === saved.id ? saved : other)),
      );
      void client.invalidateQueries({ queryKey: queries.endpointSecrets(endpoint.id).queryKey });
      toast('done', 'New secret active. Both sign for the next 10 minutes');
    },
    onError: (error) => toast('failed', error.message),
  });
  const secretById = new Map(revealed.data?.map(({ id, secret }) => [id, secret]));

  return (
    <section>
      <h2>Signing secret</h2>
      <ul className={styles.secrets}>
        {endpoint.secrets.map((entry) => {
          const secret = isShown ? secretById.get(entry.id) : undefined;
          return (
            <li key={entry.id}>
              <code>{secret ?? 'whsec_••••••••••••••••'}</code>
              {secret !== undefined && <CopyButton text={secret} />}
              <small>
                {entry.expiresAt === null ? 'Current' : `Old, signs until ${formatFullTime(entry.expiresAt)}`}
              </small>
            </li>
          );
        })}
      </ul>
      {revealed.isError && (
        <p role="alert" className={styles.hint}>
          {revealed.error.message}
        </p>
      )}
      <div className={styles.buttons}>
        <Button onClick={() => setIsShown((shown) => !shown)}>{isShown ? 'Hide' : 'Show'}</Button>
        <Button isBusy={rotate.isPending} onClick={() => rotate.mutate()}>
          Replace it
        </Button>
      </div>
      <p className={styles.hint}>
        After a replacement, requests carry both signatures for 10 minutes, so receivers can switch without a
        gap.
      </p>
    </section>
  );
}
