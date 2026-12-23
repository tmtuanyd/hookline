import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveConnection, type EventStream, type LiveStatus } from './connection.ts';

class FakeStream implements EventStream {
  readyState = 0;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor(readonly since: string) {}
  close(): void {
    this.readyState = 2;
  }
  message(id: string, data: object): void {
    this.readyState = 1;
    this.onmessage?.(new MessageEvent('message', { lastEventId: id, data: JSON.stringify(data) }));
  }
  fail(readyState: 0 | 2): void {
    this.readyState = readyState;
    this.onerror?.(new Event('error'));
  }
}

const time = { kind: 'time', serverTime: '2026-01-01T00:00:00Z' };
let streams: FakeStream[];
let statuses: LiveStatus[];
let connection: LiveConnection;
const latest = (): FakeStream => streams.at(-1) as FakeStream;

beforeEach(() => {
  vi.useFakeTimers();
  streams = [];
  statuses = [];
  connection = new LiveConnection({
    since: '100',
    open: (since) => {
      const stream = new FakeStream(since);
      streams.push(stream);
      return stream;
    },
    onMessage: () => {},
    onStatus: (status) => statuses.push(status),
    onRefused: () => {},
  });
});
afterEach(() => {
  connection.close();
  vi.useRealTimers();
});

describe('LiveConnection', () => {
  it('starts at the snapshot and continues from the last id after a silent death', () => {
    expect(latest().since).toBe('100');
    latest().message('250', time);
    vi.advanceTimersByTime(24_000);
    expect(streams).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    expect(streams).toHaveLength(2);
    expect(streams[0]?.readyState).toBe(2);
    expect(latest().since).toBe('250');
    expect(statuses.at(-1)).toBe('reconnecting');
  });

  it('leaves an ordinary dropped connection to the browser', () => {
    latest().message('250', time);
    latest().fail(0);
    vi.advanceTimersByTime(3_000);
    expect(streams).toHaveLength(1);
    latest().message('260', time);
    expect(statuses.at(-1)).toBe('live');
  });

  it('opens a new stream after a refusal, waiting longer each time', () => {
    latest().fail(2);
    vi.advanceTimersByTime(1_000);
    expect(streams).toHaveLength(2);
    latest().fail(2);
    vi.advanceTimersByTime(1_000);
    expect(streams).toHaveLength(2);
    vi.advanceTimersByTime(1_000);
    expect(streams).toHaveLength(3);
  });

  it('ignores messages it does not know and stops for good when closed', () => {
    latest().message('250', { kind: 'from-the-future' });
    connection.close();
    connection.reconnectNow();
    vi.advanceTimersByTime(60_000);
    expect(streams).toHaveLength(1);
  });
});
