import type { DirectionsResponse } from '../src/types/api.js';
import { withFallback } from './_lib/fallback.js';
import { handle, jsonResponse, readJson } from './_lib/http.js';
import { orsDirections } from './_lib/ors.js';
import { parseRouteRequest } from './_lib/validation.js';
import { valhallaDirections } from './_lib/valhalla.js';

export async function POST(request: Request): Promise<Response> {
  return handle(request, async () => {
    const query = parseRouteRequest(await readJson(request));
    const route: DirectionsResponse = await withFallback(
      () => valhallaDirections(query),
      () => orsDirections(query),
    );
    return jsonResponse(route);
  });
}
