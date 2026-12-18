import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { parseMapping } from '@facet/runtime';

it('the generated Halvard mapping.json parses with the runtime schema', () => {
  const doc = JSON.parse(readFileSync(fileURLToPath(new URL('../../../config/mappings/halvard/mapping.json', import.meta.url)), 'utf8'));
  expect(parseMapping(doc).mappings.map((m) => `${m.resource}:${m.component}`)).toEqual(['hosts:HostsTable', 'alerts:AlertFeed', 'hosts:RiskCard']);
});
