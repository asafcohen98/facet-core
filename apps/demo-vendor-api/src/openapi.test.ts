import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Validator } from '@seriousme/openapi-schema-validator';
import type { RouteOptions } from 'fastify';
import { buildOpenApi } from './openapi';
import { operations, toOpenApiPath } from './routes';
import { buildServer } from './server';

const committedPath = fileURLToPath(new URL('../../../specs/halvard.json', import.meta.url));
const spec = buildOpenApi() as { paths: Record<string, Record<string, { description: string; operationId: string }>> };

describe('Halvard OpenAPI document', () => {
  it('is a valid OpenAPI 3.1 document', async () => {
    const v = new Validator();
    const res = await v.validate(structuredClone(spec) as Parameters<Validator["validate"]>[0]);
    expect(res.errors ?? []).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it('matches the committed specs/halvard.json (run spec:generate after changing routes)', () => {
    const committed = JSON.parse(readFileSync(committedPath, 'utf8'));
    expect(committed).toEqual(spec);
  });

  it('documents every authenticated route the server registers, and nothing else', async () => {
    const app = buildServer();
    const routes: string[] = [];
    app.addHook('onRoute', (r: RouteOptions) => {
      for (const m of [r.method].flat()) if (m !== 'HEAD') routes.push(`${m} ${toOpenApiPath(r.url)}`);
    });
    await app.ready();
    await app.close();
    const documented = Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`));
    const undocumented = new Set(['GET /healthz', 'GET /readyz', 'GET /openapi.json']);
    expect(routes.filter((r) => !undocumented.has(r)).sort()).toEqual(documented.sort());
  });

  it('gives every operation a unique id and a real description', () => {
    const ids = operations.map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const o of operations) expect(o.description.length).toBeGreaterThan(20);
  });

  it('describes side effects and reversibility of every write (manifest drafting input, M3b)', () => {
    for (const o of operations.filter((x) => x.method === 'POST')) {
      expect(o.description, o.operationId).toMatch(/revers|undo|cannot be|reopen/i);
    }
  });

  it('exposes the four actions the brief requires', () => {
    expect(operations.filter((o) => o.method === 'POST').map((o) => o.operationId).sort()).toEqual(
      ['isolateHost', 'releaseHost', 'resolveAlert', 'revokeUserSessions'].sort(),
    );
  });
});
