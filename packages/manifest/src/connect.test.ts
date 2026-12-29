import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { addDraftWidget, apiRecords, loadManifest } from './index';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const spec = parse(read('../../../apps/billing-api/openapi.yaml')) as unknown;
const rules = read('../../../config/manifest.billing.yaml');

describe('connecting a widget from the API', () => {
  it('lists what the API offers and which of it the rules already show', () => {
    const records = apiRecords(spec, rules);
    const invoices = records.find((r) => r.reads === 'listInvoices');
    expect(invoices?.inUseAs).toBeDefined();
    expect(invoices?.actions.length).toBeGreaterThan(0);
  });

  it('adds one as a draft under a free id, keeping the comments and every existing widget', () => {
    const minimal = 'version: 1\n# our rules\nwidgets: {}\n';
    const records = apiRecords(spec, minimal);
    expect(records.every((r) => r.inUseAs === undefined)).toBe(true);
    const first = records[0];
    if (first === undefined) throw new Error('no records');
    const once = addDraftWidget(minimal, spec, first.id);
    expect(once.widgetId).toBe(first.id);
    expect(once.text).toContain('# our rules');
    expect(loadManifest(once.text).widgets[first.id]?.source.op).toBe(first.reads);
    expect(once.check).toEqual([]);
    expect(once.review.some((r) => r.message.includes('permission'))).toBe(true);
    const twice = addDraftWidget(once.text, spec, first.id);
    expect(twice.widgetId).toBe(`${first.id}_2`);
    expect(Object.keys(loadManifest(twice.text).widgets)).toEqual([first.id, `${first.id}_2`]);
  });

  it('keeps the whose-records rule of a widget already reading the same records, and asks for one otherwise', () => {
    const credits = apiRecords(spec, rules).find((r) => r.reads === 'getCredits');
    if (credits === undefined) throw new Error('no credits record');
    const d = addDraftWidget(rules, spec, credits.id);
    expect(loadManifest(d.text).widgets[d.widgetId]?.access).toEqual({ enforcedBy: 'backend' });
    expect(d.review).toContainEqual({ path: `widgets.${d.widgetId}.access`, message: 'Whose records: the same rule as credits, which reads the same records' });
    const fresh = addDraftWidget('version: 1\nwidgets: {}\n', spec, credits.id);
    expect(loadManifest(fresh.text).widgets[fresh.widgetId]?.access).toBeUndefined();
    expect(fresh.review.some((r) => r.path.endsWith('.access') && r.message.startsWith('Say which records'))).toBe(true);
  });

  it('says so when the API has no such record', () => {
    expect(() => addDraftWidget(rules, spec, 'nope')).toThrow(/no record called nope/);
  });
});
