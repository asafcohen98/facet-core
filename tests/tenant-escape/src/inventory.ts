import type { FastifyInstance, RouteOptions } from 'fastify';

/** Builds a service and returns every route it registers, as "METHOD /path" keys. */
export async function collectRoutes(build: () => FastifyInstance): Promise<string[]> {
  const app = build();
  const routes: string[] = [];
  app.addHook('onRoute', (route: RouteOptions) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const m of methods) routes.push(`${m} ${route.url}`);
  });
  await app.ready();
  await app.close();
  return routes.sort();
}

/** HEAD routes are generated from GET routes and run the same handler. */
const asGet = (route: string) => route.replace(/^HEAD /, 'GET ');

/** Routes that are neither public nor covered by a tenant-escape case. */
export function uncoveredRoutes(
  routes: readonly string[],
  publicRoutes: ReadonlySet<string>,
  covered: ReadonlySet<string>,
): string[] {
  return routes.filter((r) => !publicRoutes.has(asGet(r)) && !covered.has(asGet(r)));
}

/** Fills path params with a syntactically valid placeholder. */
export const samplePath = (route: string) => (route.split(' ')[1] ?? '').replace(/:[A-Za-z_]+/g, 'abc_0000');
