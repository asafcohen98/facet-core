// Cordon on a real open-source product, end to end, the way a vendor would connect it:
//  1. read the product's API description where the settings point (a URL, `auto`, a file, GraphQL);
//  2. draft the manifest from it and run the contract check on the draft;
//  3. render a widget through the engine as a signed-in person, and run an action on one of its records;
//  4. check permissions hold: a person without the widget's permission sees nothing, one without the
//     action's permission gets no button;
//  5. verify the activity log's chain.
// Usage: tsx packages/proxy/oss/harness.ts <product.json> → prints a JSON report, exits 1 if a step failed.
import { readFileSync } from 'node:fs';
import { createMockAuth, createMockFlags, createRestBackend, routeBackends } from '@facet/adapters';
import { createEngine, createMemoryStore, generatePem, loadSigningKeys } from '@facet/engine';
import { checkManifest, generateManifest, loadApiDescription, loadManifest, manifestOps } from '@facet/manifest';
import { parse, stringify } from 'yaml';
import { resolveApiSources } from '../src/api-sources';
import { backendFromEnv, otherBackendsFromEnv } from '../src/config';

export interface ProductCase {
  readonly name: string;
  /** The Cordon settings for this product (as cordon.yaml would produce them). */
  readonly env: Record<string, string>;
  /** Draft only these parts of the API (manifest:generate --only). */
  readonly only?: readonly string[];
  /** The widget to render, its params, and an action to run on its first record with this input. */
  readonly widget: string;
  readonly params?: Record<string, string>;
  readonly action?: { readonly id: string; readonly input: Record<string, unknown> };
  /** Extra manifest edits, as a vendor would make after the draft (dot path → value). */
  /** false for a stand-in that keeps nothing (stripe-mock), or an action whose input names no field of the record. */
  readonly recheck?: boolean;
  readonly edits?: Record<string, unknown>;
  /** A manifest file to start from (one `manifest:suggest` wrote) in place of the draft. */
  readonly manifest?: string;
}

type Json = Record<string, unknown>;
interface Step { readonly step: string; readonly ok: boolean; readonly detail: string }

function setPath(o: Json, path: string, v: unknown): void {
  const parts = path.split('.');
  let cur: Json = o;
  for (const p of parts.slice(0, -1)) cur = (cur[p] ??= {}) as Json;
  cur[parts.at(-1) ?? ''] = v;
}

export async function runCase(c: ProductCase): Promise<{ name: string; ok: boolean; steps: Step[] }> {
  const steps: Step[] = [];
  const step = (s: string, ok: boolean, detail: string) => { steps.push({ step: s, ok, detail }); return ok; };
  const env: Record<string, string | undefined> = { ...c.env };
  try {
    // 1. The API description, where the vendor's settings point.
    const found = await resolveApiSources(env);
    step('read the API description', true, found.map((a) => `${a.name}: ${a.kind}, ${String(a.operations)} operations from ${a.source}`).join('; '));
    const doc = loadApiDescription(readFileSync(env.FACET_OPENAPI ?? '', 'utf8')).doc;

    // 2. The draft manifest and its contract check.
    const draft = generateManifest(doc, c.only === undefined ? {} : { only: c.only });
    const widgets = Object.keys((parse(draft.yaml) as { widgets?: Json }).widgets ?? {});
    step('draft the manifest', widgets.length > 0 && draft.check.length === 0,
      `${String(widgets.length)} widgets (${widgets.join(', ')}), ${String(draft.review.length)} decisions for a person, ${String(draft.skipped.length)} operations left out, contract check: ${draft.check.length === 0 ? 'passes' : draft.check.map((f) => `${f.path}: ${f.message}`).slice(0, 3).join('; ')}`);
    const m = parse(c.manifest === undefined ? draft.yaml : readFileSync(c.manifest, 'utf8')) as Json;
    // As a vendor would: let this widget's action run for a person without an approval step, for the test.
    if (c.action !== undefined) {
      setPath(m, `widgets.${c.widget}.actions.${c.action.id}.default`, 'allow');
      setPath(m, `widgets.${c.widget}.actions.${c.action.id}.agents`, 'allow');
    }
    for (const [k, v] of Object.entries(c.edits ?? {})) setPath(m, k, v);
    const manifestText = stringify(m);
    const manifest = loadManifest(manifestText);
    const errors = checkManifest(manifest, doc).filter((f) => f.level === 'error');
    if (!step('check the edited manifest against the API', errors.length === 0, errors.length === 0 ? 'passes' : errors.slice(0, 3).map((f) => `${f.path}: ${f.message}`).join('; '))) return { name: c.name, ok: false, steps };

    // 3. The engine, on the product's own API.
    const ops = manifestOps(manifest);
    const backend = routeBackends(
      createRestBackend(backendFromEnv(env, ops)),
      Object.fromEntries(otherBackendsFromEnv(env, ops).map((b) => [b.name, createRestBackend(b.options)])),
    );
    const perms = [...new Set([...manifestText.matchAll(/permission: (\S+)/g)].map((x) => x[1] ?? ''))];
    const w = manifest.widgets[c.widget];
    const readPerm = w?.requires.permission;
    const auth = await createMockAuth({
      users: [
        { id: 'pat@vendor', name: 'Pat', tenantId: 'acme', roles: ['admin', 'tester'] },
        { id: 'robin@vendor', name: 'Robin', tenantId: 'acme', roles: ['reader'] },
        { id: 'sky@vendor', name: 'Sky', tenantId: 'acme', roles: ['outsider'] },
      ],
      permissions: { tester: perms, reader: readPerm === undefined ? [] : [readPerm], outsider: [] },
    });
    const { privatePem, publicPem } = generatePem();
    const store = createMemoryStore();
    const engine = createEngine({ manifest, manifestText, auth, flags: createMockFlags({ acme: {} }), backend, keys: await loadSigningKeys(privatePem, publicPem), store });

    const token = await auth.tokenFor('pat@vendor');
    const r = await engine.render({ token, widget: c.widget, ...(c.params === undefined ? {} : { params: c.params }), surface: 'oss-e2e' });
    if (!r.ok || r.payload.kind === 'unavailable') { step(`render ${c.widget}`, false, r.ok ? `unavailable: ${(r.payload as { reason?: string }).reason ?? ''}` : r.reason); return { name: c.name, ok: false, steps }; }
    const rows = r.payload.rows;
    const shown = r.payload.fields.map((f) => `${f.key}${f.treatment === 'clear' ? '' : ` (${f.treatment})`}`);
    step(`render ${c.widget}`, rows.length > 0, `${String(rows.length)} records; fields ${shown.join(', ')}`);

    // 4. Permissions.
    const asReader = await engine.render({ token: await auth.tokenFor('robin@vendor'), widget: c.widget, ...(c.params === undefined ? {} : { params: c.params }), surface: 'oss-e2e' });
    const readerRows = asReader.ok && asReader.payload.kind !== 'unavailable' ? asReader.payload.rows : undefined;
    const readerActions = readerRows?.flatMap((x) => x.actions).length ?? -1;
    step('a person with read permission only sees the records and no buttons', readerRows !== undefined && readerRows.length === rows.length && readerActions === 0, `${String(readerRows?.length ?? 0)} records, ${String(readerActions)} buttons`);
    const asOutsider = await engine.render({ token: await auth.tokenFor('sky@vendor'), widget: c.widget, ...(c.params === undefined ? {} : { params: c.params }), surface: 'oss-e2e' });
    step('a person without the widget\'s permission sees nothing', asOutsider.ok && asOutsider.payload.kind === 'unavailable', asOutsider.ok ? asOutsider.payload.kind : asOutsider.reason);

    // 5. An action on the first record that offers it.
    if (c.action !== undefined) {
      const actionId = c.action.id;
      const target = rows.find((x) => x.actions.some((a) => a.id === actionId));
      const button = target?.actions.find((a) => a.id === actionId);
      if (button === undefined) step(`run ${actionId}`, false, 'no record offers the button');
      else {
        const res = await engine.act({ token, capability: button.capability, input: c.action.input, surface: 'oss-e2e' });
        step(`run ${actionId} on record ${String(target?.id)}`, res.outcome === 'executed', `${res.outcome}: ${res.reason}`);
        // An API can answer 200 and change nothing (a body it never read): read the record again and compare.
        const again = await engine.render({ token, widget: c.widget, ...(c.params === undefined ? {} : { params: c.params }), surface: 'oss-e2e' });
        const after = again.ok && again.payload.kind !== 'unavailable' ? again.payload.rows.find((x) => x.id === target?.id)?.values : undefined;
        const checked = Object.entries(c.action.input).filter(([k]) => after !== undefined && Object.hasOwn(after, k));
        const differ = checked.filter(([k, v]) => String(after?.[k]) !== String(v));
        if (checked.length > 0 && c.recheck !== false) step('the change is in the product when read again', differ.length === 0, differ.length === 0 ? checked.map(([k, v]) => `${k} = ${String(v)}`).join(', ') : differ.map(([k, v]) => `${k}: wanted ${String(v)}, reads ${String(after?.[k])}`).join('; '));
      }
    }

    const verdict = await engine.verify('acme');
    step('the activity log verifies', verdict.ok, JSON.stringify(verdict));
  } catch (e) {
    step('error', false, e instanceof Error ? e.message : String(e));
  }
  return { name: c.name, ok: steps.every((s) => s.ok), steps };
}

if (process.argv[2] !== undefined) {
  // ${NAME} in a case's settings is read from the environment (a local test token, never in the file).
  const text = readFileSync(process.argv[2], 'utf8').replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_m, n: string) => process.env[n] ?? '');
  const c = JSON.parse(text) as ProductCase;
  const report = await runCase(c);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
}
