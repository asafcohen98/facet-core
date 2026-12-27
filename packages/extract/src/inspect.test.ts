import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { apiMap } from './apimap';
import { judge, reportMarkdown, sampleGateway } from './inspect';

const wp = (p: string) => readFileSync(resolve(import.meta.dirname, '../../../apps/watchpost', p), 'utf8');
const map = apiMap(wp('openapi.yaml'), wp('cordon/manifest.yaml'));

describe('apiMap', () => {
  it("finds each call's operation and what in the manifest uses it", () => {
    expect(map('GET', '/v1/teams/northwind/alerts')).toMatchObject({ operationId: 'listTeamAlerts', usedBy: ['widget alerts (list)'] });
    // A made-up answer in the list's shape, for a check with no sample: two records, each its own id.
    expect((map('GET', '/v1/teams/northwind/alerts').stand as { data: { id: string }[] }).data.map((a) => a.id)).toEqual(['1', '2']);
    expect(map('POST', '/v1/alerts/a1/acknowledge')).toEqual({ operationId: 'acknowledgeAlert', usedBy: ['action alerts.acknowledge_alert'] });
    expect(map('GET', '/v1/teams/northwind/alerts.csv')).toEqual({ usedBy: [] });
    expect(map('DELETE', '/v1/alerts/a1')).toEqual({ usedBy: [] });
  });

  it('knows an operation the manifest does not use', () => {
    const noActions = apiMap(wp('openapi.yaml'), wp('cordon/manifest.yaml').replace(/\n {4}actions:[\s\S]*$/, '\n'));
    expect(noActions('POST', '/v1/alerts/a1/acknowledge')).toEqual({ operationId: 'acknowledgeAlert', usedBy: [] });
  });
});

describe('the self-check', () => {
  it('answers mapped calls from samples and refuses the rest', async () => {
    const gw = sampleGateway(JSON.parse(wp('cordon/samples.json')) as never, map);
    expect((await gw.answer({ method: 'GET', path: '/v1/teams/northwind/alerts', headers: {} })).status).toBe(200);
    expect((await gw.answer({ method: 'POST', path: '/v1/alerts/a9/acknowledge', headers: {} })).status).toBe(204);
    expect((await gw.answer({ method: 'GET', path: '/v1/teams/northwind/alerts.csv', headers: {} })).status).toBe(404);
    expect(gw.calls.map((c) => c.answer)).toEqual(['sample', 'sample', 'unmapped']);
  });

  it('says which parts work and which will not, inside an agent', () => {
    const r = judge(
      {
        widget: 'Watchpost alerts',
        bytes: 500_000,
        router: 'BrowserRouter',
        rendered: { text: 120, errors: [] },
        calls: [
          { call: 'GET /v1/teams/northwind/alerts', operationId: 'listTeamAlerts', usedBy: ['widget alerts (list)'], answer: 'sample', status: 200 },
          { call: 'POST /v1/alerts/a1/acknowledge', operationId: 'acknowledgeAlert', usedBy: ['action alerts.acknowledge_alert'], answer: 'sample', status: 204 },
          { call: 'GET /v1/teams/northwind/alerts.csv', usedBy: [], answer: 'unmapped', status: 404 },
        ],
        buttons: [
          { label: 'Export CSV', calls: ['GET /v1/teams/northwind/alerts.csv'], errors: [], blocked: [] },
          { label: 'Acknowledge Disk almost full', calls: ['POST /v1/alerts/a1/acknowledge', 'GET /v1/teams/northwind/alerts'], errors: [], blocked: [] },
        ],
        blocked: ['https://telemetry.watchpost.example/v1/events'],
        escaped: [],
        hostUse: [],
      },
      [],
    );
    expect(r.passed).toBe(false);
    const fails = r.findings.filter((f) => f.level === 'fail').map((f) => f.message);
    expect(fails).toEqual(['"Export CSV" will not work inside an agent: it calls GET /v1/teams/northwind/alerts.csv, which Cordon cannot answer.']);
    expect(r.findings.filter((f) => f.level === 'ok').map((f) => f.message)).toEqual([
      "It renders inside the app's own providers (BrowserRouter swapped for a memory router).",
      'Cordon answers GET /v1/teams/northwind/alerts (widget alerts (list)); POST /v1/alerts/a1/acknowledge (action alerts.acknowledge_alert).',
      '"Acknowledge Disk almost full" works: POST /v1/alerts/a1/acknowledge, GET /v1/teams/northwind/alerts.',
    ]);
    expect(r.findings.find((f) => f.area === 'network')?.level).toBe('warn');
    expect(reportMarkdown(r)).toContain('1 thing(s) will not work inside an agent.');
  });

  it('reports a call no button made on its own', () => {
    const r = judge({ widget: 'w', bytes: 1, router: 'none', rendered: { text: 5, errors: [] }, calls: [{ call: 'GET /v1/me', usedBy: [], answer: 'unmapped', status: 404 }], buttons: [], blocked: [], escaped: [], hostUse: [] }, []);
    expect(r.findings.filter((f) => f.level === 'fail').map((f) => f.message)).toEqual(['GET /v1/me is not in your API description, so Cordon cannot answer it.']);
  });

  it('fails a widget that talks to the chat or the model, and flags links', () => {
    const r = judge({ widget: 'w', bytes: 1, router: 'none', rendered: { text: 5, errors: [] }, calls: [], buttons: [], blocked: [], escaped: [], hostUse: ['ui/message: {"role":"user"}', 'ui/update-model-context: {}', 'tools/call delete_everything', 'ui/open-link: https://example.com'] }, []);
    expect(r.passed).toBe(false);
    expect(r.findings.filter((f) => f.area === 'host').map((f) => f.level)).toEqual(['fail', 'fail', 'fail', 'warn']);
  });

  it('fails a page that renders nothing', () => {
    const r = judge({ widget: 'w', bytes: 1, router: 'none', rendered: { text: 0, errors: ['boom'] }, calls: [], buttons: [], blocked: [], escaped: ['https://x.example/'], hostUse: [] }, []);
    expect(r.passed).toBe(false);
    expect(r.findings.map((f) => f.message)).toEqual(['Nothing rendered inside the agent.', 'Error while rendering: boom', 'A request reached the network: https://x.example/.']);
  });
});
