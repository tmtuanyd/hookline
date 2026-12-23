import type { LiveMessage } from '@hookline/core';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api } from '../api/client.ts';
import { queries, updateCachedDeliveries } from '../api/queries.ts';
import { applyAttempt } from './attempts.ts';
import { LiveConnection } from './connection.ts';
import { LiveStore, type LiveState } from './live-store.ts';

const LiveContext = createContext<LiveStore | null>(null);

const FIRST_LOAD_RETRY_MS = 2_000;

/** Owns the event stream of the dashboard and feeds the store and the query caches from it. */
export function LiveProvider({ children }: { children: ReactNode }): ReactNode {
  const client = useQueryClient();
  const [store] = useState(() => new LiveStore());

  useEffect(() => {
    const abort = new AbortController();
    let connection: LiveConnection | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const loadSnapshot = async (): Promise<string> => {
      const { serverTime, attempts } = await api.recentAttempts(abort.signal);
      store.syncClock(serverTime);
      store.replace(attempts);
      return String(Date.parse(serverTime));
    };

    const onMessage = (message: LiveMessage): void => {
      if (message.kind !== 'reset') return void handleMessage(message, store, client);
      void loadSnapshot().catch(() => {});
      void client.invalidateQueries();
    };

    // First the snapshot, then the stream from the time of the snapshot, so nothing falls in between.
    const start = (): void => {
      loadSnapshot().then(
        (since) => {
          if (abort.signal.aborted) return;
          connection = new LiveConnection({
            since,
            open: (position) => new EventSource(`/api/live?since=${position}`),
            onMessage,
            onStatus: (status) => store.setStatus(status),
            onRefused: () => void client.invalidateQueries({ queryKey: queries.workspace.queryKey }),
          });
        },
        () => {
          if (!abort.signal.aborted) retry = setTimeout(start, FIRST_LOAD_RETRY_MS);
        },
      );
    };
    start();

    const reconnect = (): void => connection?.reconnectNow();
    window.addEventListener('online', reconnect);
    return () => {
      window.removeEventListener('online', reconnect);
      clearTimeout(retry);
      abort.abort();
      connection?.close();
    };
  }, [client, store]);

  return <LiveContext value={store}>{children}</LiveContext>;
}

function handleMessage(
  message: Exclude<LiveMessage, { kind: 'reset' }>,
  store: LiveStore,
  client: QueryClient,
): void {
  switch (message.kind) {
    case 'time':
      return void store.syncClock(message.serverTime);
    case 'endpoint':
      void client.invalidateQueries({ queryKey: queries.endpoints.queryKey });
      void client.invalidateQueries({ queryKey: queries.workspace.queryKey });
      return;
    case 'attempts': {
      store.merge(message.attempts);
      updateCachedDeliveries(client, (delivery) => message.attempts.reduce(applyAttempt, delivery));
      for (const deliveryId of new Set(message.attempts.map((attempt) => attempt.deliveryId))) {
        // Requests and responses are not in the message, so an open delivery is read again.
        void client.invalidateQueries({ queryKey: queries.delivery(deliveryId).queryKey });
      }
    }
  }
}

export function useLiveStore(): LiveStore {
  const store = use(LiveContext);
  if (store === null) throw new Error('useLiveStore needs a LiveProvider');
  return store;
}

export function useLiveState<Selected>(select: (state: LiveState) => Selected): Selected {
  const store = useLiveStore();
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}
