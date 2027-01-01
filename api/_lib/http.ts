import { ApiError, ProviderError } from './errors.js';

/** Sent to every external service instead of the browser's own User-Agent. */
const USER_AGENT = 'baranovichi-route-planner/0.1';
const MAX_BODY_BYTES = 4_096;

/**
 * Stops other websites from using this API in a visitor's browser.
 * It does not stop scripts: they can send any headers.
 */
function assertSameOrigin(request: Request): void {
  const host = request.headers.get('host') ?? new URL(request.url).host;
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  const foreignOrigin = origin !== null && (!URL.canParse(origin) || new URL(origin).host !== host);
  if (foreignOrigin || site === 'cross-site' || site === 'same-site') {
    throw new ApiError('FORBIDDEN_ORIGIN', 'Запросы с других сайтов запрещены.');
  }
}

/** Common wrapper of all endpoints. Nothing is logged: errors could reveal coordinates. */
export async function handle(request: Request, respond: () => Promise<Response>): Promise<Response> {
  try {
    assertSameOrigin(request);
    return await respond();
  } catch (error) {
    const known =
      error instanceof ApiError
        ? error
        : error instanceof ProviderError
          ? error.toApiError()
          : new ApiError('INTERNAL', 'Внутренняя ошибка сервера.');
    return jsonResponse(known.toBody(), { status: known.status });
  }
}

export function jsonResponse(body: unknown, { status = 200, cacheControl = 'no-store' } = {}): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' },
  });
}

export async function readJson(request: Request): Promise<unknown> {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
    throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Ожидается Content-Type: application/json.');
  }
  const tooLarge = () => new ApiError('PAYLOAD_TOO_LARGE', 'Слишком большой запрос.');
  // The header allows refusing before the body is read. It can be absent or wrong, so the body is measured too.
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw tooLarge();
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw tooLarge();
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError('INVALID_JSON', 'Тело запроса не является корректным JSON.');
  }
}

interface UpstreamRequest {
  signal: AbortSignal;
  headers?: Record<string, string>;
  /** Makes it a POST request with a JSON body. */
  body?: unknown;
}

/**
 * Calls an external service. Only the headers listed here leave the server,
 * never the visitor's cookies, IP address or User-Agent.
 */
export async function fetchUpstream(url: string, { signal, headers, body }: UpstreamRequest): Promise<{ status: number; body: unknown }> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        // ORS answers 406 to a GeoJSON route request that accepts only application/json.
        Accept: 'application/json, application/geo+json',
        'User-Agent': USER_AGENT,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal,
    });
    text = await response.text();
  } catch {
    throw new ProviderError(signal.aborted ? 'timeout' : 'network');
  }
  if (response.status === 429) throw new ProviderError('rate_limited');
  if (response.status >= 500) throw new ProviderError('upstream_error');
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    throw new ProviderError('upstream_error');
  }
}
