import type {
  ApiErrorBody,
  ApiErrorCode,
  DirectionsResponse,
  GeocodeResponse,
  GeocodeScope,
  MatrixResponse,
  ReverseRequest,
  ReverseResponse,
  RouteRequest,
  RouteWaypoint,
} from '../types/api.js';
import type { LngLat } from '../types/geo.js';

// Nothing here is logged: requests and errors could reveal where the user is.

// A Record, so that the compiler notices a code that is missing here.
const KNOWN_CODES: Record<ApiErrorCode, true> = {
  INVALID_JSON: true,
  INVALID_MODE: true,
  INVALID_POINTS: true,
  POINT_OUT_OF_BOUNDS: true,
  INVALID_RADIUS: true,
  INVALID_QUERY: true,
  INVALID_SCOPE: true,
  FORBIDDEN_ORIGIN: true,
  PAYLOAD_TOO_LARGE: true,
  UNSUPPORTED_MEDIA_TYPE: true,
  POINT_UNREACHABLE: true,
  NO_ROUTE: true,
  RATE_LIMITED: true,
  UPSTREAM_TIMEOUT: true,
  UPSTREAM_ERROR: true,
  SERVER_MISCONFIGURED: true,
  INTERNAL: true,
};

/** `message` is Russian and can be shown to the user. */
export class ApiClientError extends Error {
  override readonly name = 'ApiClientError';
  readonly pointIndexes: number[] | undefined;
  readonly waypoints: RouteWaypoint[] | undefined;

  constructor(
    readonly code: ApiErrorCode,
    /** HTTP status; 0 when there was no answer at all (no connection). */
    readonly status: number,
    message: string,
    { pointIndexes, waypoints }: Pick<ApiErrorBody['error'], 'pointIndexes' | 'waypoints'> = {},
  ) {
    super(message);
    this.pointIndexes = pointIndexes;
    this.waypoints = waypoints;
  }
}

/** A cancelled request is not a failure: nothing should be shown to the user. */
export const isAbortError = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';

// A cancelled request rejects with the reason of its signal, never with ApiClientError.

export const fetchMatrix = (req: RouteRequest, signal?: AbortSignal): Promise<MatrixResponse> => post('matrix', req, signal);

export const fetchDirections = (req: RouteRequest, signal?: AbortSignal): Promise<DirectionsResponse> =>
  post('directions', req, signal);

/** The server accepts 3 to 120 characters. */
export const fetchGeocode = (q: string, scope: GeocodeScope, signal?: AbortSignal): Promise<GeocodeResponse> =>
  send(`geocode?${new URLSearchParams({ q, scope })}`, { signal });

export const fetchReverse = ([lng, lat]: LngLat, signal?: AbortSignal): Promise<ReverseResponse> =>
  post('reverse', { lng, lat } satisfies ReverseRequest, signal);

const post = <T>(path: string, body: object, signal?: AbortSignal): Promise<T> =>
  send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });

async function send<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`/api/${path}`, init);
    text = await response.text();
  } catch (error) {
    init.signal?.throwIfAborted();
    if (isAbortError(error)) throw error;
    throw new ApiClientError('UPSTREAM_ERROR', 0, 'Нет связи с сервером. Проверьте подключение к интернету.');
  }
  init.signal?.throwIfAborted();

  const body = parseObject(text);
  if (response.ok && body) return body as T;
  const error = body?.error as Partial<ApiErrorBody['error']> | undefined;
  // The hosting platform has errors of its own in the same shape, with other codes and English messages.
  if (!response.ok && error?.code && Object.hasOwn(KNOWN_CODES, error.code) && typeof error.message === 'string') {
    throw new ApiClientError(error.code, response.status, error.message, error);
  }
  throw new ApiClientError('UPSTREAM_ERROR', response.status, 'Сервис временно недоступен. Попробуйте позже.');
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
