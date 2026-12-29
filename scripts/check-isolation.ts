// CI: test, demo and preview runs are kept apart from production.
//   npx tsx scripts/check-isolation.ts
// 1. This job itself (a test run unless CORDON_ENVIRONMENT says otherwise) holds no production database or
//    secret: the same check every Cordon process makes at start-up (packages/adapters/src/environment.ts).
// 2. With VERCEL_TOKEN set (a read-only token, kept as a CI secret), each hosted project's settings: no secret
//    or database setting may apply to Production and to Preview or Development at once, since every pushed
//    branch (a dependency bump included) builds and runs as a preview. Names only: values are never asked for.
//    VERCEL_TEAM_ID picks the team; CORDON_VERCEL_PROJECTS the projects (comma-separated).
import { assertIsolated, sharedWithProduction, type PlatformSetting } from '../packages/adapters/src/environment';

const env = { CORDON_ENVIRONMENT: 'test', ...process.env };
assertIsolated(env, { service: 'This CI job' });
process.stdout.write(`ok: this job (${env.CORDON_ENVIRONMENT ?? 'test'}) holds no production database or secret\n`);

const token = process.env.VERCEL_TOKEN?.trim();
if (token === undefined || token === '') {
  process.stdout.write('skipped: hosted projects (no VERCEL_TOKEN)\n');
  process.exit(0);
}
const team = process.env.VERCEL_TEAM_ID?.trim();
const projects = (process.env.CORDON_VERCEL_PROJECTS ?? 'cordon-control-plane,cordon-auth,cordon-mcp,acme-billing-desk,watchpost-live').split(',').map((p) => p.trim()).filter(Boolean);
let failed = false;
for (const project of projects) {
  const url = new URL(`https://api.vercel.com/v10/projects/${encodeURIComponent(project)}/env`);
  if (team !== undefined && team !== '') url.searchParams.set('teamId', team);
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    process.stdout.write(`fail: ${project}: Vercel answered ${String(res.status)}\n`);
    failed = true;
    continue;
  }
  const body = (await res.json()) as { envs?: { key?: unknown; target?: unknown; type?: unknown }[] };
  const settings: PlatformSetting[] = (body.envs ?? []).map((e) => ({
    key: String(e.key),
    target: Array.isArray(e.target) ? e.target.map(String) : typeof e.target === 'string' ? [e.target] : [],
    type: String(e.type),
  }));
  const shared = sharedWithProduction(settings);
  if (shared.length === 0) process.stdout.write(`ok: ${project}: no secret or database setting shared with Preview or Development\n`);
  else {
    failed = true;
    process.stdout.write(`fail: ${project}: shared between Production and Preview or Development: ${shared.join(', ')}. Limit them to Production (for a database integration, in its connected-projects settings).\n`);
  }
}
process.exit(failed ? 1 : 0);
