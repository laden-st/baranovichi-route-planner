import type { IncomingMessage } from 'node:http';
import { buffer } from 'node:stream/consumers';
import solid from '@solidjs/vite-plugin';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const API_ROUTES = ['directions', 'geocode', 'matrix', 'reverse'];
const SERVER_ENV = ['ORS_API_KEY', 'VALHALLA_CLIENT_ID'];

/** Runs the Vercel functions from api/ inside `npm run dev`. The key stays in the Node process. */
function apiDevServer(): Plugin {
  return {
    name: 'api-dev-server',
    apply: 'serve',
    configureServer(server) {
      const { mode, envDir, root } = server.config;
      const env = loadEnv(mode, envDir || root, '');
      for (const name of SERVER_ENV) process.env[name] ??= env[name] ?? '';

      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
        if (!/^\/api(\/|$)/.test(url.pathname)) return next();
        try {
          const response = await runFunction(req, url);
          res.writeHead(response.status, Object.fromEntries(response.headers));
          res.end(await response.text());
        } catch (error) {
          next(error);
        }
      });

      async function runFunction(req: IncomingMessage, url: URL): Promise<Response> {
        const route = url.pathname.slice('/api/'.length);
        if (!API_ROUTES.includes(route)) return new Response('Not found', { status: 404 });
        const method = req.method ?? 'GET';
        const handler = (await server.ssrLoadModule(`/api/${route}.ts`))[method];
        if (typeof handler !== 'function') return new Response('Method not allowed', { status: 405 });
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, String(value));
        const body = method === 'GET' ? undefined : await buffer(req);
        return handler(new Request(url, { method, headers, body }));
      }
    },
  };
}

export default defineConfig({
  // Tests must not read the real key from .env.
  plugins: [solid(), !process.env.VITEST && apiDevServer()],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
