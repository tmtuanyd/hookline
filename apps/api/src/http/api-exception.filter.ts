import type { ApiError } from '@hookline/core';
import { InjectLogger, type Logger } from '@hookline/platform';
import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiException } from './api-exception.js';

/** Turns everything that can go wrong into the one error shape of the contract. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  constructor(@InjectLogger() private readonly logger: Logger) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const exception = toApiException(error);
    if (exception.code === 'internal_error') {
      this.logger.error({ err: error, requestId: request.id }, 'request failed');
    }
    const body: ApiError = {
      error: {
        code: exception.code,
        message: exception.message,
        requestId: request.id,
        ...(exception.details === null ? {} : { details: exception.details }),
      },
    };
    void reply.status(exception.status).send(body);
  }
}

function toApiException(error: unknown): ApiException {
  if (error instanceof ApiException) return error;
  // Raised by Nest and Fastify before a handler runs: unknown routes, broken JSON, oversized bodies.
  switch (statusOf(error)) {
    case 404:
      return new ApiException('not_found', 'There is nothing at this address');
    case 413:
      return new ApiException('payload_too_large', 'The request body is too large');
    case 400:
    case 415:
      return new ApiException('invalid_request', 'The request body must be valid JSON');
    default:
      return new ApiException('internal_error', 'Something went wrong on our side');
  }
}

function statusOf(error: unknown): number | null {
  if (error instanceof HttpException) return error.getStatus();
  if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number')
    return error.statusCode;
  return null;
}
