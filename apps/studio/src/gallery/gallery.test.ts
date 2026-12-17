import { describe, expect, it } from 'vitest';
import { parseSpec } from '@facet/spec-parser';
import spec from '../../../../specs/halvard.json' with { type: 'json' };
import { alertTimeline, attackGraph, kpis, techniqueHeatmap } from './derive';
import { listUrl, loadAll, nextCursor } from './load';

const model = parseSpec(spec);
const alertsResource = model.resources.find((r) => r.id === 'alerts');
if (alertsResource === undefined) throw new Error('alerts');
const NOW = Date.parse('2026-12-17T12:30:00Z');

describe('loading every page from the spec', () => {
  it('builds list URLs from the spec: path, limit and cursor parameters', () => {
    expect(listUrl('/u', alertsResource)).toBe('/u/alerts?limit=200');
    expect(listUrl('/u', alertsResource, 'c 2')).toBe('/u/alerts?limit=200&cursor=c+2');
  });
  it('finds next cursors in common envelopes', () => {
    expect(nextCursor({ next_cursor: 'a' })).toBe('a');
    expect(nextCursor({ next_cursor: null })).toBeUndefined();
    expect(nextCursor({ meta: { nextCursor: 'b' } })).toBe('b');
  });
  it('follows cursors, merges pages and reports truncation', async () => {
    const pages: Record<string, unknown> = {
      '/u/alerts?limit=200': { data: [{ id: 1 }], next_cursor: 'p2' },
      '/u/alerts?limit=200&cursor=p2': { data: [{ id: 2 }], next_cursor: 'p3' },
      '/u/alerts?limit=200&cursor=p3': { data: [{ id: 3 }], next_cursor: null },
    };
    const seen: string[] = [];
    const all = await loadAll('/u', alertsResource, (url) => { seen.push(url); return Promise.resolve(pages[url]); });
    expect(all.rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(all.body).toEqual({ data: [{ id: 1 }, { id: 2 }, { id: 3 }], next_cursor: 'p2' });
    expect(all.truncated).toBe(false);
    const capped = await loadAll('/u', alertsResource, (url) => Promise.resolve(pages[url]), 2);
    expect(capped).toMatchObject({ pages: 2, truncated: true });
    expect(capped.rows).toHaveLength(2);
  });
});

const alerts = [
  { severity: 'critical', status: 'open', technique: 'T1003', hostname: 'acme-dc-01', created_at: '2026-12-17T12:10:00Z' },
  { severity: 'critical', status: 'open', technique: 'T1059', hostname: 'acme-dc-01', created_at: '2026-12-17T11:05:00Z' },
  { severity: 'high', status: 'resolved', technique: 'T1003', hostname: 'acme-ws-0142', created_at: '2026-12-17T11:45:00Z' },
  { severity: 'low', status: 'open', technique: 'T1003', hostname: 'acme-ws-0142', created_at: '2026-12-15T00:00:00Z' },
  { severity: 'banana', status: 'open', technique: 'T9999', hostname: 'x', created_at: 'not a time' },
];

describe('chart data', () => {
  it('buckets alerts per hour by severity, inside the window only', () => {
    const series = alertTimeline(alerts, NOW);
    expect(series.map((s) => s.name)).toEqual(['critical', 'high']);
    const crit = series[0]?.points ?? [];
    expect(crit).toHaveLength(24);
    expect(crit.at(-1)).toEqual(['2026-12-17T12:00:00.000Z', 1]);
    expect(crit.at(-2)).toEqual(['2026-12-17T11:00:00.000Z', 1]);
  });
  it('counts technique × severity and ignores unknown severities', () => {
    const h = techniqueHeatmap(alerts);
    expect(h.yLabels).toEqual(['T1059', 'T1003']);
    expect(h.cells).toContainEqual([0, 1, 1]);
    expect(h.cells).toContainEqual([3, 1, 1]);
    expect(h.yLabels).not.toContain('T9999');
  });
  it('links hosts to techniques for open critical and high alerts only', () => {
    const g = attackGraph(alerts);
    expect(g.nodes.map((n) => n.id)).toEqual(['host:acme-dc-01', 'tech:T1003', 'tech:T1059']);
    expect(g.links).toHaveLength(2);
  });
  it('computes KPIs', () => {
    expect(kpis(alerts, [{ status: 'isolated', risk_score: 90 }, { status: 'online', risk_score: 31 }])).toEqual({
      openAlerts: 4, openCritical: 2, isolatedHosts: 1, meanRisk: 61, hosts: 2,
    });
  });
});
