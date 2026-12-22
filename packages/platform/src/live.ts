import { laneAttemptSchema, type LaneAttempt } from '@hookline/core';
import { z } from 'zod';
import type { MessageBus } from './message-bus.js';

/** What travels on the `live` channel. The API adds stream ids and forwards it to the right browsers. */
export const liveNoticeSchema = z.object({
  workspaceId: z.string(),
  attempts: z.array(laneAttemptSchema),
  changedEndpointId: z.string().nullable(),
});
export type LiveNotice = z.infer<typeof liveNoticeSchema>;

/** Postgres limits a NOTIFY payload to 8,000 bytes. An attempt is about 350. */
const ATTEMPTS_PER_NOTICE = 15;

export async function publishAttempts(
  bus: MessageBus,
  workspaceId: string,
  attempts: LaneAttempt[],
): Promise<void> {
  for (let start = 0; start < attempts.length; start += ATTEMPTS_PER_NOTICE) {
    const notice: LiveNotice = {
      workspaceId,
      attempts: attempts.slice(start, start + ATTEMPTS_PER_NOTICE),
      changedEndpointId: null,
    };
    await bus.publish('live', JSON.stringify(notice));
  }
}

export async function publishEndpointChange(
  bus: MessageBus,
  workspaceId: string,
  endpointId: string,
): Promise<void> {
  const notice: LiveNotice = { workspaceId, attempts: [], changedEndpointId: endpointId };
  await bus.publish('live', JSON.stringify(notice));
}
