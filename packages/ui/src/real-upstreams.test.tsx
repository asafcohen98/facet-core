// M1b "Done when", render half: the same element kit, with no per-tool code, renders responses
// recorded from the real Wazuh 5.0.0 and DefectDojo 3.6.100 through their own stored specs.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseSpec, type ApiModel } from '@facet/spec-parser';
import { tokenSets } from '@facet/tokens';
import { DetailCard } from './DetailCard';
import { ResourceElement } from './ResourceElement';
import { FacetThemeProvider } from './theme';

const specs = `${resolve(import.meta.dirname, '../../../specs')}/`;
const json = (p: string): unknown => JSON.parse(readFileSync(`${specs}${p}`, 'utf8'));
const recorded = (p: string): unknown => (json(`recordings/${p}`) as { response: { body: unknown } }).response.body;
const pick = (m: ApiModel, id: string) => m.resources.find((r) => r.id === id) ?? (() => { throw new Error(id); })();

const cases = [
  { tool: 'Wazuh', spec: 'wazuh-5.0.0.json', resource: 'agents', recording: 'wazuh/agents.json', expect: ['acme-', 'OS name'], columns: ['Name', 'IP', 'Status'] },
  { tool: 'DefectDojo', spec: 'defectdojo-3.6.100.json', resource: 'api.v2.findings', recording: 'defectdojo/findings.json', expect: ['SQL Injection'], columns: ['Title', 'Severity'] },
];

describe.each(cases)('$tool', ({ spec, resource, recording, expect: texts, columns }) => {
  it('renders the recorded list as a table and a detail card', () => {
    const r = pick(parseSpec(json(spec)), resource);
    const { container } = render(
      <FacetThemeProvider tokens={tokenSets.facet}>
        <ResourceElement resource={r} body={recorded(recording)} height={2000} />
      </FacetThemeProvider>,
    );
    expect(container.querySelectorAll('[data-facet-element="table"] tbody tr').length).toBeGreaterThan(3);
    expect(container.querySelector('[data-facet-element="detail"]')).not.toBeNull();
    for (const t of texts) expect(container.textContent).toContain(t);
    const headers = [...container.querySelectorAll('th')].map((th) => th.textContent ?? '');
    for (const c of columns) expect(headers).toContain(c);
    expect(headers.filter((h) => /jira/i.test(h))).toEqual([]);
  });
});

it('DefectDojo hostile finding text stays text', () => {
  const r = pick(parseSpec(json('defectdojo-3.6.100.json')), 'api.v2.findings');
  const body = recorded('defectdojo/findings.json') as { results: Record<string, unknown>[] };
  const hostile = body.results.find((f) => String(f.title).includes('<img'));
  if (hostile === undefined) throw new Error('hostile finding missing from the recording');
  const { getByTestId } = render(
    <FacetThemeProvider tokens={tokenSets.halvard}>
      <div data-testid="card"><DetailCard resource={r} record={hostile} /></div>
    </FacetThemeProvider>,
  );
  const card = getByTestId('card');
  // DefectDojo title-cases titles on import ("Onerror"), so compare with what it stored.
  expect(card.textContent).toContain(String(hostile.title));
  expect(card.textContent).toContain(String(hostile.description));
  expect(card.querySelector('img, script')).toBeNull();
});
