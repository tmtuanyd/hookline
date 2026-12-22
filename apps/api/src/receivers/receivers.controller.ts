import { setTimeout as delay } from 'node:timers/promises';
import { DELIVERY_POLICIES, planReceiverReply, type Plan, type ReceiverBehaviour } from '@hookline/core';
import { firstRow, openSecrets, Pool, rows, SecretBox } from '@hookline/platform';
import { verify, WebhookVerificationError } from '@hookline/sdk';
import { Controller, Headers, Param, Post, RawBody, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access } from '../auth/auth.guard.js';
import { notFound } from '../http/api-exception.js';
import { receiverBody } from '../workspaces/history.js';

/**
 * The built-in test receivers. They play the customer's side: check the
 * signature with the published SDK, recognise repeats by webhook-id, and then
 * answer as their behaviour says. Public like any webhook endpoint; the
 * signature is what keeps strangers out.
 */
@Controller('receivers')
@Access('public')
export class ReceiversController {
  constructor(
    private readonly pool: Pool,
    private readonly secrets: SecretBox,
  ) {}

  @Post(':endpointId')
  async receive(
    @Param('endpointId') endpointId: string,
    @Headers() headers: Record<string, string | undefined>,
    @RawBody() rawBody: Buffer | undefined,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const endpoint = await firstRow<{ plan: Plan; receiver: ReceiverBehaviour; receiver_changed_at: Date }>(
      this.pool,
      `select w.plan, e.receiver, e.receiver_changed_at
       from endpoints e join workspaces w on w.id = e.workspace_id
       where e.id = $1 and e.receiver is not null`,
      [endpointId],
    );
    if (endpoint === null) throw notFound('Receiver');
    if (!(await this.#isGenuine(endpointId, headers, rawBody?.toString('utf8') ?? ''))) {
      return void reply
        .status(401)
        .type('application/json')
        .send(receiverBody('signature does not match', false));
    }

    const plan = planReceiverReply({
      behaviour: endpoint.receiver,
      changedAt: endpoint.receiver_changed_at,
      now: new Date(),
      random: Math.random,
    });
    if (plan.kind === 'hang') {
      // Outlast the sender's timeout, then let go of the connection.
      await delay(DELIVERY_POLICIES[endpoint.plan].timeoutMs + 500);
      return void reply.status(504).send();
    }
    await delay(plan.delayMs);
    const isDuplicate =
      plan.error === null && (await this.#wasSeenBefore(endpointId, headers['webhook-id'] ?? ''));
    void reply.status(plan.statusCode).type('application/json').send(receiverBody(plan.error, isDuplicate));
  }

  /**
   * Uses only the oldest secret that is still valid. That is the position of a
   * customer who has not updated their secret yet, so a rotation without a
   * working overlap would fail here at once.
   */
  async #isGenuine(
    endpointId: string,
    headers: Record<string, string | undefined>,
    body: string,
  ): Promise<boolean> {
    const sealed = await rows<{ ciphertext: Buffer }>(
      this.pool,
      `select ciphertext from endpoint_secrets
       where endpoint_id = $1 and (expires_at is null or expires_at > now())
       order by created_at limit 1`,
      [endpointId],
    );
    const [secret] = openSecrets(this.secrets, endpointId, sealed);
    try {
      await verify({ headers, body, secret });
      return true;
    } catch (error) {
      if (error instanceof WebhookVerificationError) return false;
      throw error;
    }
  }

  /** The step every receiver of at-least-once webhooks needs: remember the id, act only the first time. */
  async #wasSeenBefore(endpointId: string, webhookId: string): Promise<boolean> {
    const entry = await firstRow<{ requests_accepted: number }>(
      this.pool,
      `insert into receiver_log (endpoint_id, webhook_id) values ($1, $2)
       on conflict (endpoint_id, webhook_id) do update set requests_accepted = receiver_log.requests_accepted + 1
       returning requests_accepted`,
      [endpointId, webhookId],
    );
    return (entry?.requests_accepted ?? 1) > 1;
  }
}
