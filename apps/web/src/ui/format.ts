import type { AttemptOutcome, AttemptSummary, DeliveryStatus } from '@hookline/core';

/** 86 ms, 2.3 s, 4 s, 41 s, 3 min, 2 h */
export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 9_950) return `${(ms / 1_000).toFixed(1).replace('.0', '')} s`;
  if (ms < 90_000) return `${Math.round(ms / 1_000)} s`;
  if (ms < 90 * 60_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const shortClock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const full = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium' });

export const formatClock = (iso: string): string => clock.format(new Date(iso));
export const formatShortClock = (iso: string): string => shortClock.format(new Date(iso));
export const formatFullTime = (iso: string): string => full.format(new Date(iso));

/** Never rounds a failure away: 99.96 % is not 100 %. */
export function formatPercent(part: number, total: number): string {
  if (total === 0) return '–';
  if (part === total) return '100%';
  const percent = Math.floor((part / total) * 1_000) / 10;
  return `${percent.toFixed(1)}%`;
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString('en')} ${count === 1 ? one : many}`;

export function describeOutcome(attempt: Pick<AttemptSummary, 'outcome' | 'statusCode'>): string {
  const names: Record<AttemptOutcome, string> = {
    in_flight: 'Waiting for the response',
    succeeded: `Delivered, ${attempt.statusCode ?? ''}`,
    http_error: `Refused, ${attempt.statusCode ?? ''}`,
    timeout: 'Timed out',
    network_error: 'Connection failed',
    blocked: 'Blocked address',
    lost: 'Worker lost',
  };
  return names[attempt.outcome];
}

export const STATUS_NAMES: Record<DeliveryStatus, string> = {
  pending: 'Waiting',
  delivering: 'Sending',
  succeeded: 'Delivered',
  dead: 'Dead',
};
