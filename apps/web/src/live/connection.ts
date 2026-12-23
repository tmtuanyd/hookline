import { liveMessageSchema, type LiveMessage } from '@hookline/core';

export type LiveStatus = 'connecting' | 'live' | 'reconnecting';

/** The parts of EventSource that are used here, so a test can supply its own. */
export type EventStream = Pick<EventSource, 'readyState' | 'close'> & {
  onmessage: ((event: MessageEvent<string>) => void) | null;
  onerror: ((event: Event) => void) | null;
};

const CLOSED = 2;
/** The server sends the time every 10 s. Two missed beats mean the connection is dead, whatever the socket says. */
const SILENCE_MS = 25_000;
const MAX_BACKOFF_MS = 15_000;

/**
 * Keeps one event stream open and never loses its place.
 *
 * EventSource reconnects by itself after a dropped connection and sends the last
 * id. It does not after an HTTP error, and it cannot notice a connection that
 * died silently, such as after sleep. In both cases this opens a new stream and
 * asks to continue from the last id it saw.
 */
export class LiveConnection {
  #stream: EventStream | null = null;
  #position: string;
  #failures = 0;
  #watchdog: ReturnType<typeof setTimeout> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #isClosed = false;

  constructor(
    private readonly options: {
      /** Where to start: the server time of the snapshot that is already on screen. */
      since: string;
      open: (since: string) => EventStream;
      onMessage: (message: LiveMessage) => void;
      onStatus: (status: LiveStatus) => void;
      /** The server refused the stream. The session may have ended. */
      onRefused: () => void;
    },
  ) {
    this.#position = options.since;
    this.#connect();
  }

  /** For moments when waiting for the watchdog would be silly, such as when the network comes back. */
  reconnectNow(): void {
    if (this.#isClosed) return;
    this.options.onStatus('reconnecting');
    this.#connect();
  }

  close(): void {
    this.#isClosed = true;
    this.#disconnect();
  }

  #connect(): void {
    this.#disconnect();
    const stream = this.options.open(this.#position);
    this.#stream = stream;
    this.#expectMessage();
    stream.onmessage = (event) => {
      if (event.lastEventId !== '') this.#position = event.lastEventId;
      this.#failures = 0;
      this.#expectMessage();
      const message = liveMessageSchema.safeParse(JSON.parse(event.data));
      // A newer server may send kinds this version does not know.
      if (!message.success) return;
      this.options.onStatus('live');
      this.options.onMessage(message.data);
    };
    stream.onerror = () => {
      this.options.onStatus('reconnecting');
      if (stream.readyState !== CLOSED) return;
      this.options.onRefused();
      this.#disconnect();
      const backoffMs = Math.min(1_000 * 2 ** this.#failures, MAX_BACKOFF_MS);
      this.#failures += 1;
      this.#retry = setTimeout(() => this.#connect(), backoffMs);
    };
  }

  #expectMessage(): void {
    clearTimeout(this.#watchdog);
    this.#watchdog = setTimeout(() => this.reconnectNow(), SILENCE_MS);
  }

  #disconnect(): void {
    clearTimeout(this.#watchdog);
    clearTimeout(this.#retry);
    this.#stream?.close();
    this.#stream = null;
  }
}
