// Evidence that Facet's upstream limiter keeps a real Wazuh under its own rate limit.
// Local-only (needs the running real-targets stack); takes about three minutes.
//   pnpm --filter @facet-app/real-targets evidence:wazuh-rate-limit
// Phase 1 sends N requests as fast as possible (what many embeds would do without Facet).
// Phase 2 waits for Wazuh's 60 s window to reset, then sends the same N through the limiter.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLimiter, upstreams } from '@facet/gateway/upstream';
import { wazuhLogin } from '../src/local';

const N = Number(process.env['N'] ?? 400);
const CONCURRENCY = 20;
const PATH = '/agents?limit=1&select=id';

const wazuh = await wazuhLogin();
const windowStart = Date.now(); // the login opened this client's 60 s window

async function run(n: number, before: () => Promise<void>): Promise<{ statuses: Record<string, number>; ms: number }> {
  const statuses: Record<string, number> = {};
  let next = 0;
  const t0 = Date.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < n) {
        next += 1;
        await before();
        const res = await wazuh.call('GET', PATH);
        const key = String(res.status);
        statuses[key] = (statuses[key] ?? 0) + 1;
      }
    }),
  );
  return { statuses, ms: Date.now() - t0 };
}

console.log(`phase 1: ${String(N)} requests, no limiter`);
const naive = await run(N, () => Promise.resolve());
console.log(JSON.stringify(naive));

const wait = windowStart + 62_000 - Date.now();
console.log(`waiting ${String(Math.ceil(wait / 1000))} s for Wazuh's window to reset`);
await new Promise((r) => setTimeout(r, Math.max(0, wait)));

const limiter = createLimiter(upstreams.wazuh);
console.log(`phase 2: ${String(N)} requests through the limiter (effective ${String(limiter.effectiveLimit)}/min)`);
const limited = await run(N, () => limiter.acquire());
limiter.close();
console.log(JSON.stringify(limited));

const result = {
  date: new Date().toISOString().slice(0, 10),
  upstream: 'Wazuh 5.0.0 (local, default access.max_request_per_minute = 300)',
  requests: N,
  concurrency: CONCURRENCY,
  naive,
  limited: { ...limited, effectiveLimitPerMinute: limiter.effectiveLimit },
};
const out = join(import.meta.dirname, '..', 'evidence', 'wazuh-rate-limit.json');
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(`written: ${out}`);
if ((naive.statuses['429'] ?? 0) === 0) throw new Error('expected the naive burst to be rate limited');
if (Object.keys(limited.statuses).some((s) => s !== '200')) throw new Error('limiter phase got non-200 responses');
