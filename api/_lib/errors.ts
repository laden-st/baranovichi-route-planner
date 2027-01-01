import type { ApiErrorBody, ApiErrorCode, FallbackReason, RouteWaypoint } from '../../src/types/api.js';

const STATUS: Record<ApiErrorCode, number> = {
  INVALID_JSON: 400,
  INVALID_MODE: 400,
  INVALID_POINTS: 400,
  POINT_OUT_OF_BOUNDS: 400,
  INVALID_RADIUS: 400,
  INVALID_QUERY: 400,
  INVALID_SCOPE: 400,
  FORBIDDEN_ORIGIN: 403,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  POINT_UNREACHABLE: 422,
  NO_ROUTE: 422,
  RATE_LIMITED: 429,
  UPSTREAM_ERROR: 502,
  UPSTREAM_TIMEOUT: 504,
  SERVER_MISCONFIGURED: 500,
  INTERNAL: 500,
};

/** An answer for the client. Messages are Russian and contain no coordinates or keys. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly details: Omit<ApiErrorBody['error'], 'code' | 'message'> = {},
  ) {
    super(message);
  }

  get status(): number {
    return STATUS[this.code];
  }

  toBody(): ApiErrorBody {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}

export const pointUnreachable = (pointIndexes: number[], waypoints?: RouteWaypoint[]): ApiError =>
  new ApiError('POINT_UNREACHABLE', 'Рядом с точкой нет подходящей дороги.', { pointIndexes, ...(waypoints && { waypoints }) });

/** A provider gave no usable answer; another provider may. */
export class ProviderError extends Error {
  constructor(readonly reason: FallbackReason) {
    super(reason);
  }

  toApiError(): ApiError {
    switch (this.reason) {
      case 'timeout':
        return new ApiError('UPSTREAM_TIMEOUT', 'Сервис карт не ответил вовремя. Попробуйте ещё раз.');
      case 'rate_limited':
        return new ApiError('RATE_LIMITED', 'Слишком много запросов к сервису карт. Попробуйте через минуту.');
      case 'no_route':
        return new ApiError('NO_ROUTE', 'Между точками нет пути для выбранного способа передвижения.');
      default:
        return new ApiError('UPSTREAM_ERROR', 'Сервис карт временно недоступен. Попробуйте позже.');
    }
  }
}
