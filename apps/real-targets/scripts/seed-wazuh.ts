// Seeds the local Wazuh manager with fictional Acme Bank agents. Idempotent.
//   pnpm --filter @facet-app/real-targets seed:wazuh
// Two agents are real containers that enroll with a short-lived token; the rest are registered only.
import { WAZUH_GROUPS, wazuhAgents } from '../src/seed-data';
import { compose, json, wazuhLogin } from '../src/local';

interface Items<T> {
  data: { affected_items: T[]; total_affected_items: number };
}
interface Agent {
  id: string;
  name: string;
  status: string;
  group?: string[];
}

const wazuh = await wazuhLogin();
const agents = wazuhAgents();

const listAgents = async (): Promise<Agent[]> =>
  json<Items<Agent>>(await wazuh.call('GET', '/agents?limit=500&select=id,name,status,group'), 'list agents').data
    .affected_items;

// 1. Groups.
const groups = json<Items<{ name: string }>>(await wazuh.call('GET', '/groups?limit=500'), 'list groups').data
  .affected_items.map((g) => g.name);
for (const g of WAZUH_GROUPS.filter((x) => !groups.includes(x))) {
  json(await wazuh.call('POST', '/groups', { group_id: g }), `create group ${g}`);
  console.log(`group created: ${g}`);
}

// 2. Registered-only agents.
const existing = new Set((await listAgents()).map((a) => a.name));
for (const a of agents.filter((x) => x.kind === 'registered' && !existing.has(x.name))) {
  json(await wazuh.call('POST', '/agents', { name: a.name }), `add agent ${a.name}`);
  console.log(`agent registered: ${a.name}`);
}

// 3. Container agents. One is healthy when its compose service runs and the manager knows it.
//    Otherwise: stop it, delete any stale registration, mint a token limited to the agents to
//    enroll, and recreate only those services. The token reaches compose through the environment
//    of that one command only.
const SERVICE: Record<string, string> = { 'acme-ws-0142': 'wazuh-agent-1', 'acme-db-07': 'wazuh-agent-2' };
const running = new Set(compose(['--profile', 'real-agents', 'ps', '--status', 'running', '--services']).split('\n'));
const known = new Map((await listAgents()).map((a) => [a.name, a]));
const toEnroll = agents.filter((x) => {
  if (x.kind !== 'container') return false;
  const svc = SERVICE[x.name];
  if (svc === undefined) throw new Error(`no compose service for ${x.name}`);
  return !(running.has(svc) && known.has(x.name));
});
if (toEnroll.length > 0) {
  const services = toEnroll.map((a) => SERVICE[a.name] ?? '');
  compose(['--profile', 'real-agents', 'rm', '-sf', ...services]);
  const stale = toEnroll.flatMap((a) => known.get(a.name)?.id ?? []);
  if (stale.length > 0) {
    json(
      await wazuh.call('DELETE', `/agents?agents_list=${stale.join(',')}&status=all&older_than=0s`),
      'delete stale agents',
    );
  }
  const minted = json<{ data: { token: string; expires: string } }>(
    await wazuh.call('POST', '/agents/enrollment-tokens', {
      address: 'wazuh-manager',
      ttl: '15m',
      max_uses: toEnroll.length,
      description: 'Facet local seed',
    }),
    'mint enrollment token',
  );
  console.log(`enrollment token minted (expires ${minted.data.expires}, uses ${String(toEnroll.length)})`);
  compose(['--profile', 'real-agents', 'up', '-d', ...services], {
    env: { ...process.env, WAZUH_ENROLLMENT_TOKEN: minted.data.token },
  });
  const deadline = Date.now() + 180_000;
  for (;;) {
    const active = (await listAgents()).filter((a) => toEnroll.some((m) => m.name === a.name) && a.status === 'active');
    if (active.length === toEnroll.length) break;
    if (Date.now() > deadline) throw new Error('container agents did not become active within 3 minutes');
    await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(`container agents active: ${toEnroll.map((m) => m.name).join(', ')}`);
}

// 4. Group membership.
const byName = new Map((await listAgents()).map((a) => [a.name, a]));
for (const a of agents) {
  const live = byName.get(a.name);
  if (live === undefined) throw new Error(`agent missing after seed: ${a.name}`);
  if (live.group?.includes(a.group) === true) continue;
  json(await wazuh.call('PUT', `/agents/${live.id}/group/${a.group}`), `assign ${a.name} to ${a.group}`);
}

const final = await listAgents();
const counts = final.reduce<Record<string, number>>((acc, a) => {
  acc[a.status] = (acc[a.status] ?? 0) + 1;
  return acc;
}, {});
console.log(`Wazuh seeded: ${String(final.length)} agents`, counts);
