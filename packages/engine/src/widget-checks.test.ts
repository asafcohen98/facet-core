// Widget checks: only the people who ship widgets record them, the verdict comes from the findings, every
// check is in the deployment-wide chain, and the console reads the latest per widget with its history.
import { createMockAuth, DEMO_PERMISSIONS, DEMO_USERS } from '@facet/adapters';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createMemoryStore, createWidgetChecks, GOVERNANCE_CHAIN, PERMISSION_PROPOSE, PERMISSION_USAGE_READ_ALL, verifyChain,
  type MemoryStore, type WidgetCheckReport, type WidgetChecks,
} from './index';

const OPERATORS = [
  { id: 'ci@acme', name: 'CI', tenantId: 'acme', roles: ['widget_publisher'] },
  { id: 'ada@acme', name: 'Ada', tenantId: 'acme', roles: ['usage_reader'] },
];
const PERMS = { ...DEMO_PERMISSIONS, widget_publisher: [PERMISSION_PROPOSE], usage_reader: [PERMISSION_USAGE_READ_ALL] };

const report = (widget: string, fails: string[] = []): WidgetCheckReport => ({
  widget, bytes: 210_000, router: 'react-router', rendered: { text: 400, errors: [] },
  calls: [{ call: 'GET /v1/teams/northwind/alerts', operationId: 'listAlerts', usedBy: ['alerts'], answer: 'sample', status: 200 }],
  buttons: [{ label: 'Acknowledge Disk almost full', calls: ['POST /v1/alerts/a1/ack'], errors: [], blocked: [] }],
  blocked: [], escaped: [], hostUse: [],
  findings: [
    { level: 'ok', area: 'render', message: 'It renders.' },
    ...fails.map((message) => ({ level: 'fail' as const, area: 'button' as const, message })),
  ],
  passed: true,
});

let store: MemoryStore;
let checks: WidgetChecks;
let as: (u: string) => Promise<string>;
let t = Date.parse('2026-12-23T08:00:00Z');

beforeEach(async () => {
  const auth = await createMockAuth({ users: [...DEMO_USERS, ...OPERATORS], permissions: PERMS });
  as = (u) => auth.tokenFor(u);
  store = createMemoryStore();
  checks = createWidgetChecks({ auth, store, clock: () => (t += 60_000) });
});

describe('Widget checks', () => {
  it('lets only someone who ships widgets record a check, and only vendor staff read them', async () => {
    expect(await checks.record(await as('ada@acme'), report('Watchpost alerts'), 'laptop')).toMatchObject({ ok: false, status: 403 });
    expect(await checks.record('not-a-token', report('Watchpost alerts'), 'laptop')).toMatchObject({ ok: false, status: 401 });
    expect((await checks.record(await as('ci@acme'), report('Watchpost alerts'), 'CI main')).ok).toBe(true);
    expect(await checks.list(await as('fiona@northwind'))).toMatchObject({ ok: false, status: 403 });
    const r = await checks.list(await as('ada@acme'));
    if (!r.ok) throw new Error(r.reason);
    expect(r.value.widgets.map((w) => [w.widget, w.latest.by, w.latest.source])).toEqual([['Watchpost alerts', 'ci@acme', 'CI main']]);
  });

  it('works the verdict out from the findings, whatever the report says', async () => {
    const r = await checks.record(await as('ci@acme'), report('Watchpost alerts', ['"Export CSV" will not work inside an agent.']), 'CI main');
    if (!r.ok) throw new Error(r.reason);
    expect(r.value.report.passed).toBe(false);
  });

  it('keeps each check in the chain and lists the latest per widget, failing widgets first, with history', async () => {
    const ci = await as('ci@acme');
    await checks.record(ci, report('Watchpost alerts'), 'CI main@1');
    await checks.record(ci, report('Acme invoices'), 'CI main@1');
    await checks.record(ci, report('Watchpost alerts', ['"Export CSV" will not work inside an agent.']), 'CI main@2');
    const r = await checks.list(ci);
    if (!r.ok) throw new Error(r.reason);
    expect(r.value.widgets.map((w) => [w.widget, w.latest.report.passed, w.latest.source])).toEqual([['Watchpost alerts', false, 'CI main@2'], ['Acme invoices', true, 'CI main@1']]);
    expect(r.value.widgets[0]!.history).toEqual([expect.objectContaining({ source: 'CI main@1', passed: true, counts: { fail: 0, warn: 0, ok: 1 } })]);
    const chain = await store.listAudit(GOVERNANCE_CHAIN);
    expect(chain.filter((e) => e.kind === 'widget.check')).toHaveLength(3);
    expect(verifyChain(chain, GOVERNANCE_CHAIN)).toMatchObject({ ok: true });
  });

  it('drops a check whose stored report was changed after it was recorded', async () => {
    const r = await checks.record(await as('ci@acme'), report('Watchpost alerts'), 'CI main');
    if (!r.ok) throw new Error(r.reason);
    await store.putSnapshot(r.value.hash, { widgetCheck: { ...r.value.report, findings: [] } });
    const l = await checks.list(await as('ci@acme'));
    expect(l.ok && l.value.widgets).toEqual([]);
  });
});

describe('Widget checks shipped with the deployment', () => {
  it('records a report file once, and again only when it changes', async () => {
    expect(await checks.importFile(report('Watchpost alerts'), 'apps/watchpost/cordon/check-report.json')).toBe('recorded');
    expect(await checks.importFile(report('Watchpost alerts'), 'apps/watchpost/cordon/check-report.json')).toBe('unchanged');
    expect(await checks.importFile(report('Watchpost alerts', ['"Export CSV" will not work inside an agent.']), 'apps/watchpost/cordon/check-report.json')).toBe('recorded');
    const r = await checks.list(await as('ci@acme'));
    if (!r.ok) throw new Error(r.reason);
    expect(r.value.widgets[0]).toMatchObject({ latest: { by: 'cordon@deploy', report: { passed: false } }, history: [{ by: 'cordon@deploy', passed: true }] });
  });
});
