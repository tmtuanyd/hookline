import type { ReceiverBehaviour } from './contract.js';

/** How long a "recovering" receiver stays down after it was created or taken down. */
export const RECOVERY_MS = 40_000;

/** How many simulated events one demo workspace may receive. */
export const SIMULATED_EVENT_LIMIT = 3_000;

export type ReceiverReply =
  | { kind: 'reply'; statusCode: number; delayMs: number; error: string | null }
  /** Accepts the connection and never answers. */
  | { kind: 'hang' };

/** What a built-in test receiver does with a correctly signed request. `random` is a number in [0, 1). */
export function planReceiverReply(options: {
  behaviour: ReceiverBehaviour;
  changedAt: Date;
  now: Date;
  random: () => number;
}): ReceiverReply {
  const between = (min: number, max: number): number => Math.round(min + (max - min) * options.random());
  switch (options.behaviour) {
    case 'healthy':
      return { kind: 'reply', statusCode: 200, delayMs: between(25, 140), error: null };
    case 'flaky':
      return options.random() < 0.28
        ? { kind: 'reply', statusCode: 503, delayMs: between(15, 90), error: 'upstream connection reset' }
        : { kind: 'reply', statusCode: 200, delayMs: between(40, 260), error: null };
    case 'slow':
      return { kind: 'reply', statusCode: 200, delayMs: between(1_400, 2_800), error: null };
    case 'recovering':
      return options.now.getTime() < options.changedAt.getTime() + RECOVERY_MS
        ? { kind: 'reply', statusCode: 503, delayMs: between(10, 40), error: 'deploy in progress' }
        : { kind: 'reply', statusCode: 200, delayMs: between(30, 160), error: null };
    case 'failing':
      return {
        kind: 'reply',
        statusCode: 500,
        delayMs: between(15, 70),
        error: 'relation "ledger_entries" does not exist',
      };
    case 'timeout':
      return { kind: 'hang' };
  }
}
