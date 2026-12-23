import type { Workspace } from '@hookline/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { api, ApiRequestError } from '../api/client.ts';
import { queries } from '../api/queries.ts';
import { DeliverySheet } from '../deliveries/delivery-sheet.tsx';
import { LiveProvider, useLiveStore } from '../live/live-provider.tsx';
import { Button } from '../ui/button.tsx';
import { formatShortClock } from '../ui/format.ts';
import { StateMessage } from '../ui/state-message.tsx';
import { ToastProvider, useToast } from '../ui/toast.tsx';
import { useNow } from '../ui/use-now.ts';
import styles from './app-shell.module.css';
import { Logo } from './logo.tsx';
import { StartDemo } from './start-demo.tsx';
import { ThemeButton } from './theme-button.tsx';

/** The frame of the dashboard. It asks for the workspace first, because without one there is nothing to show. */
export function AppShell(): ReactNode {
  const { data: workspace, error, refetch } = useQuery(queries.workspace);
  const hasEnded = error instanceof ApiRequestError && error.code === 'unauthenticated';

  if (hasEnded) {
    return (
      <Plain>
        <StateMessage title="There is no workspace here" action={<StartDemo label="Open a new workspace" />}>
          A demo workspace lasts two hours and is then deleted with everything in it.
        </StateMessage>
      </Plain>
    );
  }
  if (workspace === undefined) {
    return (
      <Plain>
        {error === null ? (
          <p role="status" className={styles.loading}>
            Opening the workspace
          </p>
        ) : (
          <StateMessage
            title="The workspace did not load"
            action={<Button onClick={() => void refetch()}>Try again</Button>}
          >
            {error.message}
          </StateMessage>
        )}
      </Plain>
    );
  }
  return (
    // A new workspace gets a new provider, so no attempt of the old one can appear in it.
    <LiveProvider key={workspace.id}>
      <ToastProvider>
        <a className={styles.skip} href="#main">
          Skip to the content
        </a>
        <TopBar workspace={workspace} />
        <main id="main" className={styles.main} tabIndex={-1}>
          <QueueNotice workspace={workspace} />
          <Outlet />
        </main>
        <WorkspaceFooter workspace={workspace} />
        <DeliverySheet />
      </ToastProvider>
    </LiveProvider>
  );
}

function Plain({ children }: { children: ReactNode }): ReactNode {
  return (
    <main className={styles.plain}>
      <Brand to="/" />
      {children}
    </main>
  );
}

function Brand({ to }: { to: string }): ReactNode {
  return (
    <Link to={to} className={styles.brand} aria-label="Hookline, start page">
      <Logo />
      <span>Hookline</span>
    </Link>
  );
}

function TopBar({ workspace }: { workspace: Workspace }): ReactNode {
  return (
    <header className={styles.bar}>
      <Brand to="/" />
      <nav aria-label="Main" className={styles.nav}>
        <NavLink to="/app" end>
          Board
        </NavLink>
        <NavLink to="/app/deliveries">Deliveries</NavLink>
        <NavLink to="/app/dead-letters">
          Dead<span className={styles.wide}> letters</span>
          {workspace.deadLetters > 0 && <b className={styles.count}>{workspace.deadLetters}</b>}
        </NavLink>
        <NavLink to="/app/endpoints">Endpoints</NavLink>
        <NavLink to="/app/send">
          Send<span className={styles.wide}> events</span>
        </NavLink>
      </nav>
      <ThemeButton />
    </header>
  );
}

/** Says why nothing moves when the cause is Hookline itself. */
function QueueNotice({ workspace }: { workspace: Workspace }): ReactNode {
  if (workspace.queue.workersOnline > 0) return null;
  return (
    <p className={styles.notice} role="alert">
      No worker is running, so nothing is being delivered. Events are safe in the queue and go out when a
      worker is back.
    </p>
  );
}

function WorkspaceFooter({ workspace }: { workspace: Workspace }): ReactNode {
  const now = useNow(10_000, useLiveStore().now);
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: api.deleteWorkspace,
    onSuccess: async () => {
      await navigate('/');
      client.clear();
    },
    onError: (error) => toast('failed', error.message),
  });
  if (workspace.expiresAt === null) return null;
  const minutesLeft = Math.max(0, Math.round((Date.parse(workspace.expiresAt) - now) / 60_000));
  return (
    <footer className={styles.footer}>
      <p>
        Demo workspace with invented data. It is deleted at {formatShortClock(workspace.expiresAt)}, in{' '}
        {minutesLeft} min.
        {workspace.eventQuota !== null &&
          ` You have sent ${workspace.eventsUsed} of ${workspace.eventQuota.toLocaleString('en')} events.`}
      </p>
      <Button look="quiet" isBusy={remove.isPending} onClick={() => remove.mutate()}>
        Delete it now
      </Button>
    </footer>
  );
}
