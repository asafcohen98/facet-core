import { describe, expect, it } from 'vitest';
import { graphOption, heatmapOption, timelineOption, tooltipsOf, type ChartOption } from './options';

const all: [string, ChartOption][] = [
  ['timeline', timelineOption([{ name: 'Alerts', points: [['2026-12-17T00:00:00Z', 3]] }], { title: 'Alerts per hour' })],
  ['heatmap', heatmapOption({ xLabels: ['Initial Access'], yLabels: ['T1566'], cells: [[0, 0, 4]], title: 'MITRE' })],
  ['graph', graphOption({ nodes: [{ id: 'a', label: '<b>acme</b>', category: 0 }], links: [], categories: ['Host'] })],
];

describe('chart options', () => {
  it.each(all)('%s: tooltips render rich text, never HTML', (_name, option) => {
    const tips = tooltipsOf(option);
    expect(tips.length).toBeGreaterThan(0);
    for (const t of tips) {
      expect(t.renderMode).toBe('richText');
      expect(t.formatter).toBeUndefined();
    }
  });
  it.each(all)('%s: has an accessible description', (_name, option) => {
    expect(option.aria).toMatchObject({ enabled: true });
  });
  it('graph layout is deterministic (no random start, no animation)', () => {
    const series = all[2]?.[1].series;
    const g = Array.isArray(series) ? series[0] : series;
    expect(g).toMatchObject({ force: { initLayout: 'circular', layoutAnimation: false } });
  });
  it('heatmap scale starts at zero and stays positive when empty', () => {
    const o = heatmapOption({ xLabels: [], yLabels: [], cells: [] });
    expect(o.visualMap).toMatchObject({ min: 0, max: 1 });
  });
  it('stacked timelines stack every series', () => {
    const o = timelineOption([{ name: 'a', points: [] }, { name: 'b', points: [] }], { stacked: true, kind: 'line' });
    const s = Array.isArray(o.series) ? o.series : [];
    expect(s.every((x) => 'stack' in x && x.stack === 'total')).toBe(true);
  });
});
