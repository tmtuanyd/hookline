import { randomBytes } from 'node:crypto';
import { DELIVERY_POLICIES } from '@hookline/core';
import {
  claimDeliveries,
  completeAttempt,
  contextFrom,
  InjectLogger,
  MessageBus,
  openSecrets,
  Pool,
  SecretBox,
  signedHeaders,
  toLaneAttempt,
  tracer,
  withSpan,
  type DeliveryJob,
  type Logger,
} from '@hookline/platform';
import {
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { WORKER_CONFIG, type WorkerConfig } from '../config.js';
import { WebhookClient, type WebhookResponse } from '../outbound/webhook-client.js';
import { LivePublisher } from './live-publisher.js';
import { WakeUp } from './wake-up.js';

/** Claims due deliveries, sends them and stores what happened, until it is told to stop. */
@Injectable()
export class DeliveryWorker implements OnApplicationBootstrap, BeforeApplicationShutdown {
  readonly id = `wrk_${randomBytes(4).toString('hex')}`;
  readonly #running = new Set<Promise<void>>();
  readonly #wakeUp = new WakeUp();
  readonly #live: LivePublisher;
  #loop: Promise<void> = Promise.resolve();
  #isStopping = false;
  #hasGivenUp = false;

  constructor(
    private readonly pool: Pool,
    private readonly bus: MessageBus,
    private readonly secrets: SecretBox,
    private readonly client: WebhookClient,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @InjectLogger() private readonly logger: Logger,
  ) {
    this.#live = new LivePublisher(bus, logger);
  }

  get inFlight(): number {
    return this.#running.size;
  }

  onApplicationBootstrap(): void {
    const wake = (): void => this.#wakeUp.wake();
    // Not awaited: without the bus the worker still polls.
    this.bus
      .subscribe('work', { onMessage: wake, onGap: wake })
      .catch((error: unknown) => this.logger.warn({ err: error }, 'work signals unavailable, polling only'));
    this.#loop = this.#run();
    this.logger.info({ workerId: this.id, concurrency: this.config.WORKER_CONCURRENCY }, 'worker started');
  }

  /**
   * Graceful shutdown: claim nothing more, then let requests in progress finish
   * and store their results. Whatever is still open after the grace period is
   * covered by its lease and sent again by another worker.
   */
  async beforeApplicationShutdown(): Promise<void> {
    this.#isStopping = true;
    this.#wakeUp.wake();
    await this.#loop;
    this.logger.info({ workerId: this.id, inFlight: this.inFlight }, 'worker draining');
    let timer: NodeJS.Timeout | undefined;
    const graceIsOver = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.config.SHUTDOWN_GRACE_MS);
    });
    await Promise.race([Promise.allSettled(this.#running), graceIsOver]);
    clearTimeout(timer);
    this.#hasGivenUp = true;
    await this.#live.flush();
    await this.client.close();
    this.logger.info({ workerId: this.id, abandoned: this.inFlight }, 'worker stopped');
  }

  async #run(): Promise<void> {
    while (!this.#isStopping) {
      const capacity = this.config.WORKER_CONCURRENCY - this.#running.size;
      const claimed = capacity > 0 ? await this.#claim(capacity) : 0;
      // More may be due, so ask again at once. Otherwise sleep until a signal,
      // a finished request (which frees a slot) or the next poll.
      if (claimed === 0) await this.#wakeUp.wait(this.config.WORKER_POLL_MS);
    }
  }

  async #claim(capacity: number): Promise<number> {
    let jobs: DeliveryJob[];
    try {
      jobs = await claimDeliveries(this.pool, {
        workerId: this.id,
        capacity,
        leaseGraceMs: this.config.LEASE_GRACE_MS,
      });
    } catch (error) {
      this.logger.error({ err: error }, 'claim failed');
      return 0;
    }
    for (const job of jobs) {
      const task = this.#deliver(job)
        // The lease expires and the delivery is tried again; the worker itself must keep going.
        .catch((error: unknown) =>
          this.logger.error({ err: error, deliveryId: job.deliveryId }, 'attempt not stored'),
        )
        .finally(() => {
          this.#running.delete(task);
          this.#wakeUp.wake();
        });
      this.#running.add(task);
    }
    return jobs.length;
  }

  async #deliver(job: DeliveryJob): Promise<void> {
    if (job.isWatched) {
      const inFlight = { outcome: 'in_flight', statusCode: null, durationMs: null, retryAt: null } as const;
      this.#live.attempt(job.workspaceId, toLaneAttempt(job, { ...inFlight, deliveryStatus: 'delivering' }));
    }

    // Every attempt continues the trace of the request that created the event.
    const parent = contextFrom(job.traceparent);
    tracer()
      .startSpan(
        'queue.wait',
        { startTime: job.dueAt, attributes: { 'hookline.trigger': job.trigger } },
        parent,
      )
      .end(job.startedAt);
    const attributes = {
      'messaging.system': 'postgresql',
      'messaging.operation.type': 'process',
      'messaging.message.id': job.eventId,
      'hookline.delivery.id': job.deliveryId,
      'hookline.endpoint.id': job.endpointId,
      'hookline.attempt.number': job.attemptNumber,
    };
    await withSpan(
      { name: 'delivery.attempt', kind: SpanKind.CONSUMER, attributes, parent },
      async (span) => {
        const url = this.#urlOf(job);
        const requestHeaders = await signedHeaders({
          eventId: job.eventId,
          body: job.body,
          at: new Date(),
          secrets: openSecrets(this.secrets, job.endpointId, job.sealedSecrets),
        });
        const response = await this.#send(job, url, requestHeaders);
        // Closing the client broke this request off. The receiver may still have accepted it,
        // so do not store a failure; the lease records the attempt as lost.
        if (this.#hasGivenUp) return;
        const { result, ...log } = response;
        const completion = await completeAttempt(this.pool, job, result, {
          ...log,
          requestUrl: url,
          requestHeaders,
        });

        span.setAttribute('hookline.outcome', result.outcome);
        if (result.outcome !== 'succeeded')
          span.setStatus({ code: SpanStatusCode.ERROR, message: result.outcome });
        const fields = {
          deliveryId: job.deliveryId,
          endpointId: job.endpointId,
          attempt: job.attemptNumber,
          outcome: result.outcome,
          durationMs: log.durationMs,
        };
        if (!completion.recorded) {
          this.logger.warn(fields, 'lease expired before the result was stored, result discarded');
          return;
        }
        this.logger.info({ ...fields, status: completion.attempt.deliveryStatus }, 'attempt finished');
        if (job.isWatched) this.#live.attempt(job.workspaceId, completion.attempt);
        if (completion.breakerChanged) this.#live.endpointChanged(job.workspaceId, job.endpointId);
      },
    );
  }

  #urlOf(job: DeliveryJob): string {
    return job.target.kind === 'external'
      ? job.target.url
      : new URL(`/receivers/${job.endpointId}`, this.config.RECEIVER_BASE_URL).href;
  }

  #send(job: DeliveryJob, url: string, headers: Record<string, string>): Promise<WebhookResponse> {
    const webhook = { url, headers, body: job.body, timeoutMs: DELIVERY_POLICIES[job.plan].timeoutMs };
    return withSpan(
      { name: 'POST webhook', kind: SpanKind.CLIENT, attributes: { 'http.request.method': 'POST' } },
      async () => {
        const response = await this.#dispatch(job, webhook);
        if ('statusCode' in response.result) {
          trace.getActiveSpan()?.setAttribute('http.response.status_code', response.result.statusCode);
        }
        return response;
      },
    );
  }

  #dispatch(
    job: DeliveryJob,
    webhook: Parameters<WebhookClient['sendExternal']>[0],
  ): Promise<WebhookResponse> {
    if (job.target.kind === 'receiver') return this.client.sendToReceiver(webhook);
    if (this.config.ALLOW_EXTERNAL_ENDPOINTS) return this.client.sendExternal(webhook);
    return Promise.resolve({
      result: { outcome: 'blocked', error: 'External endpoints are switched off on this server' },
      durationMs: 0,
      responseHeaders: null,
      responseBody: null,
      responseTruncated: false,
    });
  }
}
