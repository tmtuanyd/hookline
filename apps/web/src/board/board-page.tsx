import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { queries } from '../api/queries.ts';
import { Button } from '../ui/button.tsx';
import { StateMessage } from '../ui/state-message.tsx';
import { Board } from './board.tsx';
import styles from './board.module.css';

export function BoardPage(): ReactNode {
  const endpoints = useQuery(queries.endpoints);
  const { data: workspace } = useQuery(queries.workspace);
  if (endpoints.data !== undefined && workspace !== undefined) {
    return <Board endpoints={endpoints.data} workspace={workspace} />;
  }
  return (
    <section className={styles.board}>
      {endpoints.isError ? (
        <StateMessage
          title="The endpoints did not load"
          action={<Button onClick={() => void endpoints.refetch()}>Try again</Button>}
        >
          {endpoints.error.message}
        </StateMessage>
      ) : (
        <p className={styles.notice} role="status">
          Loading the board
        </p>
      )}
    </section>
  );
}
