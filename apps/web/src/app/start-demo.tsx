import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../ui/button.tsx';
import styles from './start-demo.module.css';

/** Creates a demo workspace and opens it. The API client loads on demand, which keeps it off the landing page. */
export function StartDemo({ label = 'Open a live workspace' }: { label?: string }): ReactNode {
  const client = useQueryClient();
  const navigate = useNavigate();
  const start = useMutation({
    mutationFn: async () => (await import('../api/client.ts')).api.createDemo(),
    onSuccess: async (workspace) => {
      client.clear();
      client.setQueryData(['workspace'], workspace);
      await navigate('/app');
    },
  });
  return (
    <div className={styles.start}>
      <Button
        look="primary"
        className={styles.button}
        isBusy={start.isPending}
        onClick={() => start.mutate()}
      >
        {start.isPending ? 'Setting up the workspace' : label}
      </Button>
      {start.isError && (
        <p role="alert" className={styles.error}>
          {start.error.message}
        </p>
      )}
    </div>
  );
}
