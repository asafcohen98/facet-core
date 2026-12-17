// Chart data from Halvard's alerts and hosts. Which fields feed which chart is hard-coded here for the
// M2 gallery; from M4 it comes from the approved mapping.json instead (principle 1: deterministic code).
import type { GraphData, HeatmapData, TimeSeries } from '@facet/ui';
import type { Row } from './load';

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'informational'] as const;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const HOUR = 3_600_000;

/** Alerts per hour over the last `hours`, one series per severity (oldest first). */
export function alertTimeline(alerts: readonly Row[], now: number, hours = 24): TimeSeries[] {
  const end = Math.floor(now / HOUR) * HOUR;
  const start = end - (hours - 1) * HOUR;
  return SEVERITIES.map((sev) => {
    const counts = new Array<number>(hours).fill(0);
    for (const a of alerts) {
      if (a.severity !== sev) continue;
      const t = Date.parse(str(a.created_at) ?? '');
      if (Number.isNaN(t)) continue;
      const i = Math.floor((t - start) / HOUR);
      if (i >= 0 && i < hours) counts[i] = (counts[i] ?? 0) + 1;
    }
    return { name: sev, points: counts.map((c, i) => [new Date(start + i * HOUR).toISOString(), c] as const) };
  }).filter((s) => s.points.some((p) => p[1] > 0));
}

/** MITRE technique × severity counts, the `top` techniques by volume. */
export function techniqueHeatmap(alerts: readonly Row[], top = 12): HeatmapData {
  const byTech = new Map<string, number[]>();
  for (const a of alerts) {
    const tech = str(a.technique);
    const s = SEVERITIES.indexOf(a.severity as (typeof SEVERITIES)[number]);
    if (tech === undefined || s === -1) continue;
    const row = byTech.get(tech) ?? new Array<number>(SEVERITIES.length).fill(0);
    row[s] = (row[s] ?? 0) + 1;
    byTech.set(tech, row);
  }
  const ranked = [...byTech.entries()]
    .sort((a, b) => b[1].reduce((x, y) => x + y, 0) - a[1].reduce((x, y) => x + y, 0) || a[0].localeCompare(b[0]))
    .slice(0, top)
    .reverse();
  return {
    title: 'Alerts by MITRE ATT&CK technique and severity',
    xLabels: [...SEVERITIES],
    yLabels: ranked.map(([t]) => t),
    cells: ranked.flatMap(([, counts], y) => counts.map((c, x) => [x, y, c] as const)),
  };
}

/** Hosts with open critical or high alerts, linked to the techniques seen on them. */
export function attackGraph(alerts: readonly Row[], maxHosts = 14): GraphData {
  const open = alerts.filter((a) => a.status === 'open' && (a.severity === 'critical' || a.severity === 'high'));
  const hostCount = new Map<string, number>();
  for (const a of open) {
    const h = str(a.hostname);
    if (h !== undefined) hostCount.set(h, (hostCount.get(h) ?? 0) + 1);
  }
  const hosts = [...hostCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, maxHosts);
  const keep = new Set(hosts.map(([h]) => h));
  const techCount = new Map<string, number>();
  const links = new Map<string, { source: string; target: string }>();
  for (const a of open) {
    const h = str(a.hostname);
    const t = str(a.technique);
    if (h === undefined || t === undefined || !keep.has(h)) continue;
    techCount.set(t, (techCount.get(t) ?? 0) + 1);
    links.set(`${h}→${t}`, { source: `host:${h}`, target: `tech:${t}` });
  }
  return {
    title: 'Open critical and high alerts: hosts and techniques',
    categories: ['Host', 'Technique'],
    nodes: [
      ...hosts.map(([h, n]) => ({ id: `host:${h}`, label: h, category: 0, value: n })),
      ...[...techCount.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => ({ id: `tech:${t}`, label: t, category: 1, value: n })),
    ],
    links: [...links.values()],
  };
}

export interface Kpis {
  readonly openAlerts: number;
  readonly openCritical: number;
  readonly isolatedHosts: number;
  readonly meanRisk: number;
  readonly hosts: number;
}

export function kpis(alerts: readonly Row[], hosts: readonly Row[]): Kpis {
  const open = alerts.filter((a) => a.status === 'open');
  const risks = hosts.map((h) => h.risk_score).filter((r): r is number => typeof r === 'number');
  return {
    openAlerts: open.length,
    openCritical: open.filter((a) => a.severity === 'critical').length,
    isolatedHosts: hosts.filter((h) => h.status === 'isolated').length,
    meanRisk: risks.length === 0 ? 0 : Math.round(risks.reduce((x, y) => x + y, 0) / risks.length),
    hosts: hosts.length,
  };
}
