import type { MatrixResponse } from '../src/types/api.js';
import { withFallback } from './_lib/fallback.js';
import { handle, jsonResponse, readJson } from './_lib/http.js';
import { orsMatrix } from './_lib/ors.js';
import { parseRouteRequest } from './_lib/validation.js';
import { valhallaMatrix } from './_lib/valhalla.js';

export async function POST(request: Request): Promise<Response> {
  return handle(request, async () => {
    const query = parseRouteRequest(await readJson(request));
    const matrix: MatrixResponse = await withFallback(
      () => valhallaMatrix(query),
      () => orsMatrix(query),
    );
    return jsonResponse(matrix);
  });
}
