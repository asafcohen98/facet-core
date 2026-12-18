import { afterEach, describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { parseSpec } from '@facet/spec-parser';
import { seedAll, INJECTION_ALERT } from '../../../apps/demo-vendor-api/src/seed';
import {
  anthropicSuggester,
  buildRequest,
  DEFAULT_MODEL,
  mapHeuristic,
  refineWithModel,
  type ModelRequest,
  type Suggester,
  type Suggestions,
} from './index';
import { component, halvardSpec, halvardSpecText, resource, wazuhSpec } from './test-helpers';

const recorder = (answer: (req: ModelRequest) => unknown = () => ({ bindings: [], events: [] })) => {
  const requests: ModelRequest[] = [];
  const suggest: Suggester = async (req) => {
    requests.push(req);
    return answer(req);
  };
  return { requests, suggest };
};

/** Every string and number value in the seeded Halvard data, as the API would return it. */
function seededValues(): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string' || typeof v === 'number') out.add(String(v));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(seedAll(Date.UTC(2026, 11, 17, 12)));
  return out;
}

describe('stage 2 never sends response data to the model', () => {
  it('requests carry the schema only: no seeded record value appears in any request', async () => {
    const schemaText = halvardSpecText();
    // Values that are also schema vocabulary (enum values such as "online", field names) are not data leaks.
    const leaks = [...seededValues()].filter((v) => v.length >= 4 && !schemaText.includes(v));
    expect(leaks.length).toBeGreaterThan(3000); // the check is meaningful: hostnames, IPs, emails, ids, alert text…
    expect(leaks.some((v) => v.includes(INJECTION_ALERT.text))).toBe(true);

    const { requests, suggest } = recorder();
    const halvard = halvardSpec();
    for (const [r, c] of [['hosts', 'HostsTable'], ['alerts', 'AlertFeed'], ['hosts', 'RiskCard'], ['users', 'RiskCard'], ['vulnerabilities', 'AlertFeed']] as const) {
      const res = resource(halvard, r);
      await refineWithModel(res, component(c), mapHeuristic(res, component(c)), suggest);
    }
    expect(requests.length).toBeGreaterThanOrEqual(3); // the model was actually asked
    const sent = requests.map((q) => q.system + q.user).join('\n');
    for (const v of leaks) if (sent.includes(v)) throw new Error(`response data reached the model request: ${JSON.stringify(v)}`);
  });

  it('drops spec examples: a canary example value never reaches the model', async () => {
    const doc = JSON.parse(halvardSpecText());
    doc.components.schemas.Host.properties.hostname.examples = ['CANARY-7781-example'];
    doc.components.schemas.Host.properties.hostname.default = 'CANARY-7781-default';
    const res = resource(parseSpec(doc), 'hosts');
    const req = buildRequest(res, component('RiskCard'), { targets: ['name'], events: [] }, mapHeuristic(res, component('RiskCard')));
    expect(req.user).toContain('hostname');
    expect(req.user).not.toContain('CANARY-7781');
  });

  it('copies only allowlisted keys for fields', () => {
    const res = resource(halvardSpec(), 'hosts');
    const req = buildRequest(res, component('RiskCard'), { targets: ['caption'], events: [] }, mapHeuristic(res, component('RiskCard')));
    const body = JSON.parse(req.user.slice(req.user.indexOf('{'), req.user.lastIndexOf('}') + 1));
    const keys = new Set<string>(body.resource.fields.flatMap((f: object) => Object.keys(f)));
    for (const k of keys) expect(['path', 'type', 'format', 'enum', 'required', 'description']).toContain(k);
  });

  it('does not call the model when stage 1 is confident about everything', async () => {
    const { requests, suggest } = recorder();
    const res = resource(halvardSpec(), 'hosts');
    const out = await refineWithModel(res, component('HostsTable'), mapHeuristic(res, component('HostsTable')), suggest);
    expect(out.asked).toBe(false);
    expect(requests).toEqual([]);
  });
});

describe('stage 2 validation', () => {
  const res = resource(halvardSpec(), 'hosts');
  const card = component('RiskCard');
  const base = mapHeuristic(res, card); // caption ← os at low confidence; trend unbound
  const run = (answer: Suggestions | unknown) => refineWithModel(res, card, base, recorder(() => answer).suggest);

  it('rejects answers that do not match the schema', async () => {
    const out = await run({ bindings: [{ target: 'caption' }] });
    expect(out.rejected[0]).toMatch(/^invalid answer/);
    expect(out.mapping).toBe(base);
  });

  it('rejects unknown fields, incompatible types and closed targets', async () => {
    const out = await run({
      bindings: [
        { target: 'caption', source: 'customer_secret', enumMap: null, confidence: 0.9, reason: 'x' },
        { target: 'trend', source: 'last_seen', enumMap: null, confidence: 0.9, reason: 'x' },
        { target: 'score', source: 'open_alert_count', enumMap: null, confidence: 0.9, reason: 'x' },
      ],
      events: [{ event: 'onInvestigate', action: 'deleteEverything', confidence: 0.9, reason: 'x' }],
    });
    expect(out.rejected).toEqual([
      'caption: unknown source customer_secret',
      'trend: last_seen has an incompatible type',
      'score: not an open target',
      'onInvestigate: unknown item action deleteEverything',
    ]);
    expect(out.mapping.bindings.find((b) => b.target === 'score')?.source).toBe('risk_score');
  });

  it('rejects enum maps that miss a source value or invent a target value', async () => {
    const alerts = resource(halvardSpec(), 'alerts');
    const feed = component('AlertFeed');
    const low = { ...mapHeuristic(alerts, feed) };
    const weak = { ...low, bindings: low.bindings.map((b) => (b.target === 'items[].level' ? { ...b, confidence: 0.3 } : b)) };
    const out = await refineWithModel(alerts, feed, weak, recorder(() => ({
      bindings: [{ target: 'items[].level', source: 'severity', enumMap: [{ from: 'critical', to: 'sev0' }], confidence: 0.9, reason: 'x' }],
      events: [],
    })).suggest);
    expect(out.rejected).toEqual(['items[].level: enum map does not cover every value of severity']);
  });

  it('applies a valid suggestion as a model binding, capped below human certainty', async () => {
    const out = await run({ bindings: [{ target: 'caption', source: 'owner', enumMap: null, confidence: 0.99, reason: 'owner as context' }], events: [] });
    const caption = out.mapping.bindings.find((b) => b.target === 'caption');
    expect(caption).toMatchObject({ source: 'owner', stage: 'model', confidence: 0.9 });
  });

  it('raises confidence when the model agrees with stage 1', async () => {
    const out = await run({ bindings: [{ target: 'caption', source: 'os', enumMap: null, confidence: 0.8, reason: 'operating system' }], events: [] });
    const caption = out.mapping.bindings.find((b) => b.target === 'caption');
    expect(caption).toMatchObject({ source: 'os', stage: 'heuristic', confidence: 0.8 });
    expect(out.mapping.review).not.toContain('caption');
  });
});

describe('anthropicSuggester', () => {
  afterEach(() => vi.unstubAllEnvs());

  function fakeClient(result: object) {
    const calls: Record<string, unknown>[] = [];
    const client = { beta: { messages: { parse: async (p: Record<string, unknown>) => (calls.push(p), result) } } } as unknown as Anthropic;
    return { client, calls };
  }

  it('asks FACET_MODEL (default claude-sonnet-5-5) for zod-validated structured output', async () => {
    const answer = { bindings: [], events: [] };
    const { client, calls } = fakeClient({ stop_reason: 'end_turn', parsed_output: answer });
    expect(DEFAULT_MODEL).toBe('claude-sonnet-5-5');
    vi.stubEnv('FACET_MODEL', '');
    delete process.env.FACET_MODEL;
    expect(await anthropicSuggester({ client })({ system: 's', user: 'u' })).toEqual(answer);
    expect(calls[0]).toMatchObject({ model: 'claude-sonnet-5-5', system: 's', messages: [{ role: 'user', content: 'u' }] });
    expect((calls[0]?.output_config as { format?: unknown }).format).toBeDefined();

    vi.stubEnv('FACET_MODEL', 'claude-opus-5-5');
    await anthropicSuggester({ client })({ system: 's', user: 'u' });
    expect(calls[1]?.model).toBe('claude-opus-5-5');
  });

  it('fails loudly on a refusal or a cut-off answer', async () => {
    await expect(anthropicSuggester({ client: fakeClient({ stop_reason: 'refusal', parsed_output: null }).client, model: 'm' })({ system: '', user: '' })).rejects.toThrow(/declined/);
    await expect(anthropicSuggester({ client: fakeClient({ stop_reason: 'max_tokens', parsed_output: null }).client, model: 'm' })({ system: '', user: '' })).rejects.toThrow(/cut off/);
  });
});

it('wazuh agents: the model is asked about the required props stage 1 left unbound', async () => {
  const { requests, suggest } = recorder();
  const agents = resource(wazuhSpec(), 'agents');
  await refineWithModel(agents, component('HostsTable'), mapHeuristic(agents, component('HostsTable')), suggest);
  expect(requests[0]?.user).toContain('"rows[].assignee"');
});
