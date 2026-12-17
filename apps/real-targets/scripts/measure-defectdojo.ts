// Measures how much read traffic the local DefectDojo serves before latency degrades.
// DefectDojo publishes no API rate limit (it throttles only logins), so Facet's limit for it is
// derived from this measurement instead. Local-only: the numbers depend on the machine.
//   pnpm --filter @facet-app/real-targets measure:defectdojo
import { DOJO_URL, dojoLogin, http } from '../src/local';

const dojo = await dojoLogin();
const PATH = '/api/v2/findings/?limit=25';
const STEP_MS = 10_000;

function pct(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0;
}

interface Step {
  concurrency: number;
  requests: number;
  rps: number;
  p50: number;
  p95: number;
  errors: number;
}

async function step(concurrency: number): Promise<Step> {
  const latencies: number[] = [];
  let errors = 0;
  const end = Date.now() + STEP_MS;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (Date.now() < end) {
        const t = performance.now();
        const res = await http({ url: `${DOJO_URL}${PATH}`, headers: { authorization: `Token ${dojo.token}` } });
        latencies.push(performance.now() - t);
        if (res.status !== 200) errors += 1;
      }
    }),
  );
  latencies.sort((a, b) => a - b);
  return {
    concurrency,
    requests: latencies.length,
    rps: Math.round((latencies.length / STEP_MS) * 1000 * 10) / 10,
    p50: Math.round(pct(latencies, 50)),
    p95: Math.round(pct(latencies, 95)),
    errors,
  };
}

const steps: Step[] = [];
for (const c of [1, 2, 4, 8, 16, 32]) {
  const s = await step(c);
  steps.push(s);
  console.log(JSON.stringify(s));
}
const baseline = steps[0]?.p95 ?? 0;
// Sustainable: the highest throughput reached while p95 stays within 2x the single-client p95.
const healthy = steps.filter((s) => s.errors === 0 && s.p95 <= baseline * 2);
const best = healthy.reduce((a, b) => (b.rps > a.rps ? b : a), healthy[0] ?? { rps: 0 } as Step);
console.log(
  JSON.stringify({
    baselineP95: baseline,
    sustainableRps: best.rps,
    sustainablePerMinute: Math.floor(best.rps * 60),
    suggestedLimitPerMinute: Math.floor((best.rps * 60) / 2),
  }),
);
