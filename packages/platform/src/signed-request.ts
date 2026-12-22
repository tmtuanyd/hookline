import { sign } from '@hookline/sdk';
import type { SecretBox } from './crypto.js';

/** The headers of one delivery attempt, signed with every secret that is currently valid. */
export async function signedHeaders(options: {
  eventId: string;
  body: string;
  at: Date;
  secrets: readonly [string, ...string[]];
}): Promise<Record<string, string>> {
  const signature = await sign({
    id: options.eventId,
    timestamp: options.at,
    body: options.body,
    secrets: options.secrets,
  });
  return { 'content-type': 'application/json', 'user-agent': 'Hookline/1.0', ...signature };
}

export function openSecrets(
  box: SecretBox,
  endpointId: string,
  sealed: { ciphertext: Buffer }[],
): readonly [string, ...string[]] {
  const [current, ...previous] = sealed.map((secret) => box.open(secret.ciphertext, endpointId));
  if (current === undefined) throw new Error(`Endpoint ${endpointId} has no signing secret`);
  return [current, ...previous];
}
