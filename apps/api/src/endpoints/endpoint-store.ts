import type { ReceiverBehaviour } from '@hookline/core';
import { newId, type Queryable, type SecretBox } from '@hookline/platform';
import { generateSecret } from '@hookline/sdk';

export type NewEndpoint = {
  workspaceId: string;
  name: string;
  target: { kind: 'receiver'; receiver: ReceiverBehaviour } | { kind: 'external'; url: string };
  eventTypes: string[];
};

/** Inserts an endpoint with its first signing secret. Call it inside a transaction. */
export async function insertEndpoint(
  db: Queryable,
  secrets: SecretBox,
  endpoint: NewEndpoint,
): Promise<{ id: string; secret: string }> {
  const id = newId('ep');
  await db.query(
    `insert into endpoints (id, workspace_id, name, external_url, receiver, event_types) values ($1, $2, $3, $4, $5, $6)`,
    [
      id,
      endpoint.workspaceId,
      endpoint.name,
      endpoint.target.kind === 'external' ? endpoint.target.url : null,
      endpoint.target.kind === 'receiver' ? endpoint.target.receiver : null,
      endpoint.eventTypes,
    ],
  );
  const secret = generateSecret();
  await insertSecret(db, secrets, id, secret);
  return { id, secret };
}

export async function insertSecret(
  db: Queryable,
  secrets: SecretBox,
  endpointId: string,
  secret: string,
): Promise<void> {
  await db.query('insert into endpoint_secrets (id, endpoint_id, ciphertext) values ($1, $2, $3)', [
    newId('sec'),
    endpointId,
    secrets.seal(secret, endpointId),
  ]);
}
