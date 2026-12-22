import type { Logger } from './logger.js';
import type { MessageBus } from './message-bus.js';

const COALESCE_MS = 5;

/** Tells idle workers that deliveries are due. A burst of events sends one signal, not hundreds. */
export class WorkSignal {
  #timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly bus: MessageBus,
    private readonly logger: Logger,
  ) {}

  send(): void {
    if (this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      // Losing a signal only costs latency: workers poll as well.
      this.bus
        .publish('work', '')
        .catch((error: unknown) => this.logger.warn({ err: error }, 'work signal failed'));
    }, COALESCE_MS);
  }
}
