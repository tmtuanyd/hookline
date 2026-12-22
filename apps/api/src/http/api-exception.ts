import type { ApiError, ErrorCode } from '@hookline/core';

type Details = NonNullable<ApiError['error']['details']>;

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  invalid_request: 400,
  unauthenticated: 401,
  external_endpoints_disabled: 403,
  limit_reached: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  idempotency_conflict: 422,
  rate_limited: 429,
  internal_error: 500,
};

/** The only error that services and guards throw on purpose. The code decides the HTTP status. */
export class ApiException extends Error {
  override readonly name = 'ApiException';
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Details | null = null,
  ) {
    super(message);
    this.status = STATUS_BY_CODE[code];
  }
}

/**
 * Also used for resources of another workspace: answering "forbidden" would
 * confirm that the id exists.
 */
export function notFound(what: string): ApiException {
  return new ApiException('not_found', `${what} not found`);
}
