import type { ReceiverBehaviour } from '@hookline/core';

export const RECEIVER_NAMES: Record<ReceiverBehaviour, string> = {
  healthy: 'Answers',
  flaky: 'Fails now and then',
  slow: 'Answers slowly',
  recovering: 'Down for 40 s',
  failing: 'Always fails',
  timeout: 'Never answers',
};

export const RECEIVER_DETAILS: Record<ReceiverBehaviour, string> = {
  healthy: 'Replies 200 within 140 ms.',
  flaky: 'Replies 503 to about one request in four.',
  slow: 'Replies 200 after one and a half to three seconds.',
  recovering: 'Replies 503 for 40 seconds, then works again.',
  failing: 'Replies 500 to every request.',
  timeout: 'Accepts the connection and never replies.',
};
