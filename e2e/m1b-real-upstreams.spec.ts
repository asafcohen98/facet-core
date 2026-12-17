// M1b demo moment: the real Wazuh and DefectDojo run locally with fictional data, and what they serve
// today still has the shape of the recordings CI tests against.
// Local only (needs `docker compose --profile real up` and the seed):
//   FACET_REAL_TARGETS=1 pnpm e2e e2e/m1b-real-upstreams.spec.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { dojoLogin, wazuhLogin } from '../apps/real-targets/src/local';

test.skip(process.env['FACET_REAL_TARGETS'] !== '1', 'set FACET_REAL_TARGETS=1 with the real profile running');

const recording = (upstream: string, name: string): { response: { body: unknown } } =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'specs', 'recordings', upstream, `${name}.json`), 'utf8')) as {
    response: { body: unknown };
  };

/** Sorted key paths of a JSON value: arrays contribute their first element's shape. */
function shape(v: unknown, prefix = ''): string[] {
  if (Array.isArray(v)) return v.length > 0 ? shape(v[0], `${prefix}[]`) : [`${prefix}[]`];
  if (v !== null && typeof v === 'object') {
    return Object.entries(v).flatMap(([k, x]) => [`${prefix}.${k}`, ...shape(x, `${prefix}.${k}`)]).sort();
  }
  return [];
}

test('Wazuh serves the seeded fleet in the recorded shape', async () => {
  const wazuh = await wazuhLogin();
  const res = await wazuh.call('GET', '/agents?limit=500&sort=%2Bname');
  expect(res.status).toBe(200);
  const body = JSON.parse(res.body) as { data: { affected_items: { name: string; status: string }[] } };
  expect(body.data.affected_items).toHaveLength(22);
  expect(body.data.affected_items.filter((a) => a.status === 'active').map((a) => a.name).sort()).toEqual([
    'acme-db-07',
    'acme-ws-0142',
  ]);
  expect(shape(body)).toEqual(shape(recording('wazuh', 'agents').response.body));
});

test('DefectDojo serves the seeded findings, hostile text intact, in the recorded shape', async () => {
  const dojo = await dojoLogin();
  const res = await dojo.call('GET', '/api/v2/findings/?limit=100&ordering=id');
  expect(res.status).toBe(200);
  const body = JSON.parse(res.body) as { count: number; results: { title: string }[] };
  expect(body.count).toBe(33);
  expect(body.results.some((f) => f.title.includes('<img'))).toBe(true);
  expect(shape(body)).toEqual(shape(recording('defectdojo', 'findings').response.body));
});
