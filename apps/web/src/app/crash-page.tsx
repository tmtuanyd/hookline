import type { ReactNode } from 'react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { Button } from '../ui/button.tsx';
import { StateMessage } from '../ui/state-message.tsx';

/** The last resort: an unknown address, or a fault in the interface itself. */
export function CrashPage(): ReactNode {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <StateMessage
        title="There is nothing at this address"
        action={<Link to="/">Go to the start page</Link>}
      >
        The link may be old, or the workspace it belongs to has ended.
      </StateMessage>
    );
  }
  return (
    <StateMessage
      title="This page stopped working"
      action={<Button onClick={() => window.location.reload()}>Load it again</Button>}
    >
      Your events are not affected. Deliveries run on the server.
    </StateMessage>
  );
}
