import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { explain, parseManifest } from '@facet/runtime';
import { parseSpec } from '@facet/spec-parser';
import { tokenSets } from '@facet/tokens';
import { ExplainContent } from './ExplainPanel';
import { MASKED_VALUE, resourceFor, type ElementPolicyView } from './policy';
import { ResourceElement } from './ResourceElement';
import { FacetThemeProvider } from './theme';

const root = `${resolve(import.meta.dirname, '../../..')}/`;
const model = parseSpec(JSON.parse(readFileSync(`${root}specs/halvard.json`, 'utf8')) as unknown);
const hosts = model.resources.find((r) => r.id === 'hosts') ?? (() => { throw new Error('hosts'); })();
const manifest = parseManifest(JSON.parse(readFileSync(`${root}config/manifests/halvard/hosts.json`, 'utf8')) as unknown, 'hosts.json');
const wrap = (ui: ReactNode) => render(<FacetThemeProvider tokens={tokenSets.facet}><div data-testid="root">{ui}</div></FacetThemeProvider>);

const fields = Object.fromEntries(manifest.fields.map((f) => [f.path, f.path === 'owner' ? 'masked' : 'clear'])) as Record<string, 'clear' | 'masked'>;
const partnerView: ElementPolicyView = { decision: 'mask', fields, export: { allowed: false }, copy: { allowed: false }, explain: explain(manifest) };
const body = { data: [{ id: 'hst_1', hostname: 'acme-ws-0142', owner: MASKED_VALUE, status: 'online', risk_score: 40, tags: ['finance'] }] };

describe('render policy in the element', () => {
  it('shows "not available" with the manifest’s reason, and no data, when the gateway denies', () => {
    wrap(<ResourceElement resource={hosts} body={body} policy={{ decision: 'deny', reason: 'Personal data about employees is not shown inside AI assistants.' }} />);
    const el = screen.getByTestId('root');
    expect(el.querySelector('[data-facet-state="not-available"]')).not.toBeNull();
    expect(el.textContent).toContain('not shown inside AI assistants');
    expect(el.textContent).not.toContain('acme-ws-0142');
  });

  it('says which fields are masked, renders masked values as text, and deters copying', () => {
    wrap(<ResourceElement resource={hosts} body={body} policy={partnerView} />);
    expect(screen.getByTestId('masked-badge').textContent).toBe('Some fields masked');
    const el = screen.getByTestId('root');
    expect(el.querySelector('[data-copy="restricted"]')).not.toBeNull();
    expect(el.querySelector('a[href^="mailto:"]')).toBeNull();
    expect(screen.getByTestId('export').getAttribute('aria-disabled')).toBe('true');
  });

  it('offers export only when policy allows it', () => {
    const onExport = vi.fn();
    wrap(<ResourceElement resource={hosts} body={body} policy={{ ...partnerView, decision: 'allow', export: { allowed: true }, copy: { allowed: true } }} onExport={onExport} />);
    fireEvent.click(screen.getByTestId('export'));
    expect(onExport).toHaveBeenCalledOnce();
    expect(screen.getByTestId('root').querySelector('[data-copy]')).toBeNull();
  });

  it('drops fields the policy hides or does not classify', () => {
    const r = resourceFor(hosts, { decision: 'mask', fields: { id: 'clear', hostname: 'clear', owner: 'hidden' } });
    expect(r.fields.map((f) => f.path).sort()).toEqual(['hostname', 'id']);
  });
});

describe('Explain', () => {
  it('shows the approved business context word for word, and what this viewer sees of each field', () => {
    wrap(<ExplainContent explanation={explain(manifest)} fields={fields} />);
    const el = screen.getByTestId('root');
    expect(el.querySelector('[data-explain="purpose"]')?.textContent).toBe(manifest.purpose);
    expect(el.querySelector('[data-explain="business-context"]')?.textContent).toBe(manifest.businessContext);
    const isolate = el.querySelector('[data-explain-action="isolateHost"]') as HTMLElement;
    expect(within(isolate).getByText('Reversible with Release host')).toBeTruthy();
    expect(el.querySelector('[data-field="owner"]')?.getAttribute('data-treatment')).toBe('masked');
    expect(el.querySelector('[data-explain="lifecycle"]')?.textContent).toContain('Approved by lena.ortiz@halvard.example');
  });
});
