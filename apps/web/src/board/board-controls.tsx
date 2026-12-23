import type { OverviewWindow, Workspace } from '@hookline/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { useLiveState } from '../live/live-provider.tsx';
import { Button } from '../ui/button.tsx';
import { useToast } from '../ui/toast.tsx';
import styles from './board.module.css';

const WINDOWS = [
  { value: 'live', name: 'Live' },
  { value: '15m', name: '15 min' },
  { value: '1h', name: '1 hour' },
] as const;

export function BoardControls({
  window,
  onWindow,
  isPaused,
  onPause,
  workspace,
}: {
  window: 'live' | OverviewWindow;
  onWindow: (window: 'live' | OverviewWindow) => void;
  isPaused: boolean;
  onPause: () => void;
  workspace: Workspace;
}): ReactNode {
  return (
    <header className={styles.controls}>
      <h1>Attempts</h1>
      <fieldset className={styles.windows}>
        <legend className="visually-hidden">Time range</legend>
        {WINDOWS.map(({ value, name }) => (
          <label key={value}>
            <input
              type="radio"
              name="window"
              value={value}
              checked={window === value}
              onChange={() => onWindow(value)}
            />
            <span>{name}</span>
          </label>
        ))}
      </fieldset>
      {window === 'live' && (
        <Button onClick={onPause} aria-pressed={isPaused}>
          {isPaused ? 'Resume' : 'Freeze'}
        </Button>
      )}
      <ConnectionStatus isPaused={isPaused && window === 'live'} />
      <TrafficSwitch workspace={workspace} />
    </header>
  );
}

function ConnectionStatus({ isPaused }: { isPaused: boolean }): ReactNode {
  const status = useLiveState((state) => state.status);
  const text = {
    connecting: 'Connecting',
    live: isPaused ? 'Frozen. New attempts are still recorded' : null,
    reconnecting: 'Connection lost. Reconnecting, nothing will be missed',
  }[status];
  return (
    <p className={styles.connection} role="status" data-status={status}>
      {text}
    </p>
  );
}

/** Sample traffic keeps the board alive. The label says so, because none of it is real. */
function TrafficSwitch({ workspace }: { workspace: Workspace }): ReactNode {
  const client = useQueryClient();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: api.setTraffic,
    onMutate: async (trafficEnabled) => {
      await client.cancelQueries({ queryKey: queries.workspace.queryKey });
      const previous = client.getQueryData(queries.workspace.queryKey);
      if (previous !== undefined)
        client.setQueryData(queries.workspace.queryKey, { ...previous, trafficEnabled });
      return { previous };
    },
    onError: (error, _, context) => {
      if (context?.previous !== undefined) client.setQueryData(queries.workspace.queryKey, context.previous);
      toast('failed', error.message);
    },
    onSuccess: (next) => client.setQueryData(queries.workspace.queryKey, next),
  });
  if (workspace.trafficExhausted)
    return <p className={styles.connection}>The simulated traffic has used its limit</p>;
  return (
    <label className={styles.switch}>
      <input
        type="checkbox"
        role="switch"
        checked={workspace.trafficEnabled}
        onChange={(event) => mutation.mutate(event.target.checked)}
      />
      <i aria-hidden="true" />
      Simulated traffic
    </label>
  );
}
