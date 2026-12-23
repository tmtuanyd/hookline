import { isIP } from 'node:net';
import { type RateLimit } from '@hookline/core';
import { RateLimiter } from '@hookline/platform';
import { Inject, Injectable, SetMetadata, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { API_CONFIG, type ApiConfig } from '../config.js';
import { ApiException } from './api-exception.js';

const PER_ADDRESS_LIMIT = 'hookline:per-address-limit';

/** Limits a public route by client address. */
export const LimitPerAddress = (rate: RateLimit): MethodDecorator => SetMetadata(PER_ADDRESS_LIMIT, rate);

/**
 * Runs after authentication, so callers with an API key are limited by key and
 * several keys behind one office address do not share a budget.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rateLimiter: RateLimiter,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    const budget = this.#budgetFor(context, request);
    if (budget === null) return true;

    const result = await this.rateLimiter.consume(budget.key, budget.rate);
    void reply.header('ratelimit-limit', budget.rate.limit);
    void reply.header('ratelimit-remaining', result.allowed ? result.remaining : 0);
    if (result.allowed) return true;
    const seconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
    void reply.header('retry-after', seconds);
    throw new ApiException('rate_limited', `Too many requests. Try again in ${seconds} s`);
  }

  #budgetFor(context: ExecutionContext, request: FastifyRequest): { key: string; rate: RateLimit } | null {
    const caller = request.caller;
    if (caller?.kind === 'api_key') return { key: `key:${caller.apiKeyId}`, rate: caller.rate };
    const perAddress = this.reflector.get<RateLimit | undefined>(PER_ADDRESS_LIMIT, context.getHandler());
    if (perAddress === undefined) return null;
    return { key: `ip:${context.getHandler().name}:${this.#addressOf(request)}`, rate: perAddress };
  }

  #addressOf(request: FastifyRequest): string {
    const { CLIENT_ADDRESS_HEADER: name } = this.config;
    const named = name === undefined ? undefined : request.headers[name];
    return typeof named === 'string' && isIP(named) !== 0 ? named : request.ip;
  }
}
