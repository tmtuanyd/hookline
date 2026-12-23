import { RECEIVER_BEHAVIOURS, type Endpoint } from '@hookline/core';
import type { ReactNode } from 'react';
import form from '../ui/form.module.css';
import { RECEIVER_NAMES } from './receiver-names.ts';
import styles from './receiver-select.module.css';
import { useUpdateEndpoint } from './use-update-endpoint.ts';

/** Changes how a built-in test receiver answers, which is how a visitor causes failures and repairs them. */
export function ReceiverSelect({
  endpoint,
  look,
}: {
  endpoint: Endpoint;
  look: 'inline' | 'field';
}): ReactNode {
  const update = useUpdateEndpoint();
  return (
    <select
      className={look === 'inline' ? styles.inline : form.select}
      aria-label={`How the test receiver ${endpoint.name} behaves`}
      value={endpoint.receiver ?? ''}
      onChange={(event) => {
        const receiver = RECEIVER_BEHAVIOURS.find((name) => name === event.target.value);
        if (receiver !== undefined) update.mutate({ id: endpoint.id, change: { receiver } });
      }}
    >
      {RECEIVER_BEHAVIOURS.map((behaviour) => (
        <option key={behaviour} value={behaviour}>
          {RECEIVER_NAMES[behaviour]}
        </option>
      ))}
    </select>
  );
}
