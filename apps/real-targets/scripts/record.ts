// Records read responses from the seeded local Wazuh and DefectDojo into specs/recordings/, so CI
// can test against real response shapes without running either tool.
//   pnpm --filter @facet-app/real-targets record
// The data is the fictional seed. Before writing, every file is checked for the session's secrets
// (token, API password, admin password) and the run fails if one appears.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dojoLogin, envValue, readInContainer, wazuhLogin, type HttpResponse } from '../src/local';

const OUT = join(import.meta.dirname, '..', '..', '..', 'specs', 'recordings');
const KEEP_HEADERS = ['content-type', 'etag', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'allow'];

interface Recording {
  request: { method: 'GET'; path: string };
  response: { status: number; headers: Record<string, string>; body: unknown };
}

function toRecording(path: string, res: HttpResponse): Recording {
  const headers: Record<string, string> = {};
  for (const h of KEEP_HEADERS) {
    const v = res.headers[h];
    if (typeof v === 'string') headers[h] = v;
  }
  return { request: { method: 'GET', path }, response: { status: res.status, headers, body: JSON.parse(res.body) } };
}

const wazuh = await wazuhLogin();
const dojo = await dojoLogin();
const secrets = [
  wazuh.token,
  dojo.token,
  envValue(readInContainer('wazuh-manager', '/bootstrap/manager.env'), 'WAZUH_MANAGER_API_PASSWORD'),
  readInContainer('dd-uwsgi', '/secrets/admin_password'),
].filter((s) => s.length >= 16);

function write(upstream: string, name: string, rec: Recording): void {
  const text = `${JSON.stringify(rec, null, 2)}\n`;
  for (const s of secrets) if (text.includes(s)) throw new Error(`secret found in ${upstream}/${name}; not written`);
  writeFileSync(join(OUT, upstream, `${name}.json`), text);
  console.log(`${upstream}/${name}.json  ${String(rec.response.status)}`);
}

for (const u of ['wazuh', 'defectdojo']) {
  rmSync(join(OUT, u), { recursive: true, force: true });
  mkdirSync(join(OUT, u), { recursive: true });
}

// ---- Wazuh: everything its 5.0 server API serves without the indexer.
const agentsPath = '/agents?limit=500&sort=%2Bname';
const agents = await wazuh.call('GET', agentsPath);
const agentList = (JSON.parse(agents.body) as { data: { affected_items: { id: string; name: string }[] } }).data
  .affected_items;
const ws = agentList.find((a) => a.name === 'acme-ws-0142');
if (ws === undefined) throw new Error('seed missing: run seed:wazuh first');
const wazuhReads: [string, string][] = [
  ['api-info', '/'],
  ['agents', agentsPath],
  ['agent-acme-ws-0142', `/agents?agents_list=${ws.id}`],
  ['agents-summary-status', '/agents/summary/status'],
  ['agents-summary-os', '/agents/summary/os'],
  ['groups', '/groups'],
  ['group-atm-fleet-agents', '/groups/atm-fleet/agents'],
  ['error-agent-not-found', '/agents?agents_list=999'],
];
for (const [name, path] of wazuhReads) write('wazuh', name, toRecording(path, await wazuh.call('GET', path)));

// ---- DefectDojo
const findingsPath = '/api/v2/findings/?limit=100&ordering=id';
const findings = await dojo.call('GET', findingsPath);
const first = (JSON.parse(findings.body) as { results: { id: number }[] }).results[0];
if (first === undefined) throw new Error('seed missing: run seed:defectdojo first');
const dojoReads: [string, string][] = [
  ['product-types', '/api/v2/product_types/'],
  ['products', '/api/v2/products/?ordering=id'],
  ['engagements', '/api/v2/engagements/?ordering=id'],
  ['tests', '/api/v2/tests/?ordering=id'],
  ['findings', findingsPath],
  ['findings-critical', '/api/v2/findings/?severity=Critical&ordering=id'],
  ['finding-detail', `/api/v2/findings/${String(first.id)}/`],
  ['error-finding-not-found', '/api/v2/findings/999999/'],
  ['error-unknown-param', '/api/v2/findings/?not_a_filter=1'],
];
for (const [name, path] of dojoReads) write('defectdojo', name, toRecording(path, await dojo.call('GET', path)));
