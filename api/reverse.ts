import type { ReverseResponse } from '../src/types/api.js';
import { handle, jsonResponse, readJson } from './_lib/http.js';
import { photonReverse } from './_lib/ors.js';
import { parseReverseBody } from './_lib/validation.js';

/** POST keeps the visitor's position out of the URL, and so out of server logs. */
export async function POST(request: Request): Promise<Response> {
  return handle(request, async () => {
    const point = parseReverseBody(await readJson(request));
    const body: ReverseResponse = { suggestion: await photonReverse(point) };
    return jsonResponse(body);
  });
}
