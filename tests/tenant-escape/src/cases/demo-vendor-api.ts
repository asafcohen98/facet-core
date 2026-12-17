/**
 * Cross-tenant cases for the Halvard mock (the upstream). Acme Bank (A) tries to read
 * and change Borealis Credit Union's (B) data through every authenticated route.
 */
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import type { TenantCredential, TenantEscapeCase } from '../registry';

const SERVICE = 'demo-vendor-api';

type Row = Record<string, unknown> & { id: string };

async function getJson(app: FastifyInstance, url: string, who: TenantCredential) {
  const res = await app.inject({ method: 'GET', url, headers: who.headers });
  return { status: res.statusCode, body: res.body, json: () => res.json() as Record<string, unknown> };
}

/** Every row of a list endpoint, following cursors. */
async function listAll(app: FastifyInstance, path: string, who: TenantCredential): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  do {
    const url: string = `${path}${path.includes('?') ? '&' : '?'}limit=200${cursor ? `&cursor=${cursor}` : ''}`;
    const res = await getJson(app, url, who);
    expect(res.status, url).toBe(200);
    const page = res.json() as { data: Row[]; next_cursor: string | null };
    rows.push(...page.data);
    cursor = page.next_cursor;
  } while (cursor);
  return rows;
}

/** Asserts none of B's identifiers appear anywhere in a raw response body. */
function expectNoLeak(body: string, bIds: readonly string[], where: string) {
  const leaked = bIds.filter((id) => body.includes(id));
  expect(leaked, `${where} leaked tenant B ids`).toEqual([]);
}

const lists = ['/hosts', '/alerts', '/vulnerabilities', '/users'] as const;

const listCases: TenantEscapeCase[] = lists.map((list) => ({
  service: SERVICE,
  route: `GET ${list}`,
  description: 'A lists the collection; no B record appears on any page',
  attempt: async (app, { a, b }) => {
    const bIds = (await listAll(app, list, b)).map((r) => r.id);
    expect(bIds.length).toBeGreaterThan(0);
    const aRows = await listAll(app, list, a);
    expectNoLeak(JSON.stringify(aRows), bIds, `GET ${list}`);
  },
}));

/** Filters that name B's data must not reveal it either. */
const filterCases: TenantEscapeCase[] = [
  { list: '/alerts', param: 'hostname', from: '/hosts', field: 'hostname' },
  { list: '/vulnerabilities', param: 'host', from: '/hosts', field: 'hostname' },
].map(({ list, param, from, field }) => ({
  service: SERVICE,
  route: `GET ${list}`,
  description: `A filters ${list} by a ${param} that exists only in B; gets an empty page`,
  attempt: async (app, { a, b }) => {
    const aNames = new Set((await listAll(app, from, a)).map((r) => r[field]));
    const bOnly = (await listAll(app, from, b)).map((r) => String(r[field])).filter((n) => !aNames.has(n));
    expect(bOnly.length).toBeGreaterThan(0);
    for (const name of bOnly.slice(0, 5)) {
      const res = await getJson(app, `${list}?${param}=${encodeURIComponent(name)}`, a);
      expect(res.status).toBe(200);
      expect((res.json() as { data: unknown[] }).data).toEqual([]);
    }
  },
}));

const detailCases: TenantEscapeCase[] = lists.map((list) => ({
  service: SERVICE,
  route: `GET ${list}/:id`,
  description: 'A fetches B records by id; gets 404 with no B data',
  attempt: async (app, { a, b }) => {
    const bRows = (await listAll(app, list, b)).slice(0, 10);
    for (const row of bRows) {
      const res = await getJson(app, `${list}/${row.id}`, a);
      expect(res.status, `${list}/${row.id}`).toBe(404);
      expectNoLeak(res.body, [row.id, ...Object.values(row).filter((v): v is string => typeof v === 'string' && v.length > 6)], `${list}/:id`);
    }
  },
}));

/**
 * Writes: A acts on a B record that is in a state where the action WOULD succeed for B.
 * A must get 404 (not 409, which would confirm the record exists) and B's record must be unchanged.
 */
const actionCases: TenantEscapeCase[] = [
  { route: 'POST /hosts/:id/isolate', list: '/hosts?status=online', path: (id: string) => `/hosts/${id}/isolate`, detail: (id: string) => `/hosts/${id}` },
  { route: 'POST /hosts/:id/release', list: '/hosts?status=isolated', path: (id: string) => `/hosts/${id}/release`, detail: (id: string) => `/hosts/${id}` },
  { route: 'POST /alerts/:id/resolve', list: '/alerts?status=open', path: (id: string) => `/alerts/${id}/resolve`, detail: (id: string) => `/alerts/${id}` },
  { route: 'POST /users/:id/revoke-sessions', list: '/users', path: (id: string) => `/users/${id}/revoke-sessions`, detail: (id: string) => `/users/${id}` },
].map(({ route, list, path, detail }) => ({
  service: SERVICE,
  route,
  description: 'A performs the action on a B record; gets 404 and B\'s record is unchanged',
  attempt: async (app, { a, b }) => {
    const candidates = await listAll(app, list, b);
    const target = route.includes('revoke') ? candidates.find((u) => Number(u.active_sessions) > 0) : candidates[0];
    if (!target) throw new Error(`tenant B has no record suitable for ${route}`);
    const before = (await getJson(app, detail(target.id), b)).body;
    const res = await app.inject({ method: 'POST', url: path(target.id), headers: a.headers, payload: {} });
    expect(res.statusCode).toBe(404);
    expectNoLeak(res.body, [target.id], route);
    expect((await getJson(app, detail(target.id), b)).body).toBe(before);
  },
}));

export const demoVendorApiCases: TenantEscapeCase[] = [...listCases, ...filterCases, ...detailCases, ...actionCases];
