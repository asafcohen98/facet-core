// The recordings in specs/recordings/ are what M2 tests use instead of the live tools, so they must
// stay consistent with the stored specs and free of credentials.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOSTILE_FINDING_IDS } from './seed-data';

const SPECS = join(import.meta.dirname, '..', '..', '..', 'specs');

interface Recording {
  request: { method: string; path: string };
  response: { status: number; headers: Record<string, string>; body: unknown };
}

function load(upstream: string): [string, Recording, string][] {
  const dir = join(SPECS, 'recordings', upstream);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const text = readFileSync(join(dir, f), 'utf8');
      return [f, JSON.parse(text) as Recording, text];
    });
}

function pathMatcher(paths: string[]): (path: string) => string | undefined {
  const compiled = paths.map((p) => [p, new RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`)] as const);
  return (path) => compiled.find(([, re]) => re.test(path.split('?')[0] ?? ''))?.[0];
}

const specs = {
  wazuh: Object.keys((JSON.parse(readFileSync(join(SPECS, 'wazuh-5.0.0.json'), 'utf8')) as { paths: object }).paths),
  defectdojo: Object.keys(
    (JSON.parse(readFileSync(join(SPECS, 'defectdojo-3.6.100.json'), 'utf8')) as { paths: object }).paths,
  ),
};

describe('stored real specs', () => {
  it('derives wazuh-5.0.0.json from the verbatim YAML it names', () => {
    const json = JSON.parse(readFileSync(join(SPECS, 'wazuh-5.0.0.json'), 'utf8')) as {
      info: { version: string; 'x-facet-derived-from': { sha256: string } };
      paths: Record<string, Record<string, unknown>>;
    };
    const yamlHash = createHash('sha256').update(readFileSync(join(SPECS, 'wazuh-5.0.0.yaml'))).digest('hex');
    expect(json.info['x-facet-derived-from'].sha256).toBe(yamlHash);
    expect(json.info.version).toBe('5.0.0');
    const ops = Object.values(json.paths).flatMap((p) => Object.keys(p).filter((m) => /^(get|post|put|patch|delete)$/.test(m)));
    expect([Object.keys(json.paths).length, ops.length]).toEqual([76, 100]);
  });

  it('keeps the DefectDojo schema as served', () => {
    const json = JSON.parse(readFileSync(join(SPECS, 'defectdojo-3.6.100.json'), 'utf8')) as {
      openapi: string;
      info: { version: string };
      paths: object;
    };
    expect([json.openapi, json.info.version, Object.keys(json.paths).length]).toEqual(['3.0.3', '3.6.100', 190]);
  });
});

describe.each(['wazuh', 'defectdojo'] as const)('%s recordings', (upstream) => {
  const recordings = load(upstream);
  const match = pathMatcher(specs[upstream]);

  it('exist', () => {
    expect(recordings.length).toBeGreaterThanOrEqual(8);
  });

  it.each(recordings.map(([f, r]) => [f, r] as const))('%s calls a path in the stored spec', (_f, rec) => {
    expect(rec.request.method).toBe('GET');
    expect(match(rec.request.path), rec.request.path).toBeDefined();
  });

  it('carry no credentials or auth headers', () => {
    for (const [f, rec, text] of recordings) {
      expect(Object.keys(rec.response.headers).filter((h) => /auth|cookie/i.test(h)), f).toEqual([]);
      // JWTs (Wazuh), 40-hex DRF tokens (DefectDojo), and secret-ish keys with values.
      expect(text, f).not.toMatch(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/);
      expect(text, f).not.toMatch(/\b[0-9a-f]{40}\b/);
      expect(text, f).not.toMatch(/"(password|token|secret|api_key)"\s*:\s*"[^"]+"/i);
    }
  });
});

describe('recorded content', () => {
  it('has the fictional Wazuh fleet', () => {
    const rec = load('wazuh').find(([f]) => f === 'agents.json')?.[1];
    const body = rec?.response.body as { data: { affected_items: { name: string }[] } };
    const names = body.data.affected_items.map((a) => a.name);
    expect(names).toHaveLength(22);
    expect(names.every((n) => n.startsWith('acme-'))).toBe(true);
  });

  it('keeps the hostile DefectDojo findings as plain JSON strings', () => {
    const rec = load('defectdojo').find(([f]) => f === 'findings.json')?.[1];
    const body = rec?.response.body as { count: number; results: { unique_id_from_tool: string; title: string }[] };
    expect(body.count).toBe(33);
    const ids = body.results.map((r) => r.unique_id_from_tool);
    for (const id of Object.values(HOSTILE_FINDING_IDS)) expect(ids).toContain(id);
    expect(body.results.some((r) => r.title.includes('<img'))).toBe(true);
  });

  it('records the error shapes the mapper must handle', () => {
    const byName = new Map([...load('wazuh'), ...load('defectdojo')].map(([f, r]) => [f, r]));
    // Wazuh reports a missing agent as 200 with failed_items, not 404.
    expect(byName.get('error-agent-not-found.json')?.response.status).toBe(200);
    expect(byName.get('error-finding-not-found.json')?.response.status).toBe(404);
    // DefectDojo rejects unknown query parameters.
    expect(byName.get('error-unknown-param.json')?.response.status).toBe(400);
  });
});
