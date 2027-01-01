import type { GeocodeResponse } from '../src/types/api.js';
import { handle, jsonResponse } from './_lib/http.js';
import { photonSearch } from './_lib/ors.js';
import { parseGeocodeQuery } from './_lib/validation.js';

export async function GET(request: Request): Promise<Response> {
  return handle(request, async () => {
    const { q, scope } = parseGeocodeQuery(new URL(request.url).searchParams);
    const body: GeocodeResponse = { suggestions: await photonSearch(q, scope) };
    // Only the visitor's own browser may keep the answer: it saves quota when a query is repeated.
    return jsonResponse(body, { cacheControl: 'private, max-age=3600' });
  });
}
