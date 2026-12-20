import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generate, presetsOf, type GenerateInput } from './generate';

const root = resolve(import.meta.dirname, '../../..');
const json = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));
const manifests = readdirSync(join(root, 'config/manifests/halvard')).filter((f) => f.endsWith('.json')).sort().map((f) => json(join(root, 'config/manifests/halvard', f))) as GenerateInput['manifests'];
const input: GenerateInput = {
  upstream: 'halvard',
  globalName: 'FacetHalvard',
  tokens: 'halvard',
  manifests,
  mapping: json(join(root, 'config/mappings/halvard/mapping.json')) as GenerateInput['mapping'],
  libraries: { name: '@facet-app/demo-vendor-ui', css: '@facet-app/demo-vendor-ui/styles.css', releases: { '0.0.0': '@facet-app/demo-vendor-ui', '1.1.0': '@facet-app/demo-vendor-ui/next' } },
  builtins: [{ name: 'Approvals', element: 'facet.approvals', title: 'Approvals' }],
};

describe('generate', () => {
  it('names one wrapper per mapped vendor component and one neutral wrapper per unmapped element, pinned to its version', () => {
    const p = presetsOf(input);
    expect(p.map((x) => x.name)).toEqual(['AlertFeed', 'HostsTable', 'RiskCard', 'UsersList', 'VulnerabilitiesList', 'Approvals']);
    expect(p.find((x) => x.name === 'HostsTable')).toEqual({ name: 'HostsTable', element: 'halvard.hosts', component: 'HostsTable', pin: manifests.find((m) => m.element === 'halvard.hosts')?.lifecycle.version, title: 'Hosts' });
    expect(p.find((x) => x.name === 'Approvals')?.pin).toBeUndefined();
  });

  it('emits the same wrappers for every framework, and the files in the repo are current', () => {
    const files = generate(input);
    expect(Object.keys(files).sort()).toEqual(['angular.ts', 'elements.ts', 'frame.html', 'frame.ts', 'kits.ts', 'mount.ts', 'react.ts', 'vue.ts']);
    expect(files['angular.ts']).toContain('"halvard-hosts-table"');
    expect(files['kits.ts']).toContain("'@facet-app/demo-vendor-ui/next'");
    expect(files['mount.ts']).toContain('window.FacetHalvard = api');
    // No data, labels or props are baked in: those come from the gateway at run time.
    expect(Object.values(files).join('\n')).not.toMatch(/hostname|Isolate/);
    for (const [name, content] of Object.entries(files)) expect(readFileSync(join(root, 'packages/wrappers/generated/halvard', name), 'utf8')).toBe(content);
  });

  it('refuses two wrappers with the same name', () => {
    expect(() => presetsOf({ ...input, builtins: [{ name: 'HostsTable', element: 'facet.x', title: 'X' }] })).toThrow(/Two elements/);
  });
});
