// Which records a person may reach, when Cordon calls an API with a credential of its own. A service key or
// client credentials reach every customer's records: the API sees Cordon, not the person. So a widget that
// reads through such an API must say which records are this person's (`access` in the manifest: params,
// match or permission, checked by Cordon on every read and before every action), or state that the API
// itself checks the person (`access.enforcedBy: backend`), which Cordon accepts only where the API is told
// who asks. An API reached with a per-call Cordon token (cordon-jwt) gets the person in a signed token, so it
// can check them itself; access rules there are still welcome, never required.
//
// The proxy refuses to start on a manifest that leaves this open (CORDON_RECORD_ACCESS=warn only logs it),
// and a manifest change that would leave it open is refused the same way.
import { cordonScopesRecords, type Manifest } from '@facet/manifest';
import { mainApiAuth, otherApisFromEnv, type ApiAuth } from './config';

type Env = Readonly<Record<string, string | undefined>>;

/** How Cordon reaches one API: its auth, and whether it sends who asks (the tenant and user headers). */
export interface ApiReach {
  /** Undefined for the main API; otherwise the name its operations carry (`payments.createRefund`). */
  readonly name?: string | undefined;
  readonly auth: ApiAuth['kind'];
  readonly identity: boolean;
}

/** Every API the proxy calls, as the environment sets them up. */
export function apisFromEnv(env: Env): ApiReach[] {
  return [
    // The main API always gets the tenant and user headers (see createRestBackend).
    { auth: mainApiAuth(env).kind, identity: true },
    ...otherApisFromEnv(env).map((a) => ({ name: a.name, auth: a.auth.kind, identity: a.identity })),
  ];
}

const label = (a: ApiReach) => (a.name === undefined ? 'the main API' : `the ${a.name} API`);
const AUTH_WORDS: Readonly<Record<ApiAuth['kind'], string>> = {
  'service-key': 'a service key',
  'client-credentials': 'client credentials',
  none: 'no credential at all',
  'cordon-jwt': 'a per-person Cordon token',
};

/** The manifest's reads that reach every customer's records with nothing saying which are this person's. */
export function recordAccessProblems(m: Manifest, apis: readonly ApiReach[]): string[] {
  const main = apis.find((a) => a.name === undefined) ?? { auth: 'service-key' as const, identity: true };
  const apiOf = (op: string): ApiReach => {
    const dot = op.indexOf('.');
    return (dot > 0 ? apis.find((a) => a.name === op.slice(0, dot)) : undefined) ?? main;
  };
  const out: string[] = [];
  const judge = (at: string, ops: readonly string[], scoped: boolean, enforcedBy: boolean) => {
    if (scoped) return;
    const reached = [...new Set(ops)].map(apiOf);
    const broad = reached.filter((a) => a.auth !== 'cordon-jwt');
    if (broad.length === 0) return;
    if (enforcedBy) {
      const blind = broad.filter((a) => !a.identity);
      if (blind.length > 0) out.push(`${at}: access.enforcedBy is backend, but ${blind.map(label).join(' and ')} is not told who asks (identity is off), so it cannot check the person`);
      return;
    }
    const a = broad[0] ?? main;
    out.push(`${at}: reads ${label(a)} with ${AUTH_WORDS[a.auth]}, which reaches every customer's records, and does not say which are this person's. Add access (params, match or permission), or access.enforcedBy: backend if that API checks the person itself`);
  };
  for (const [wid, w] of Object.entries(m.widgets)) {
    const ops = [w.source.op, ...(w.lookup === undefined ? [] : [w.lookup.op]), ...Object.values(w.actions).map((a) => a.execute.op)];
    judge(`widgets.${wid}`, ops, cordonScopesRecords(w.access), w.access?.enforcedBy === 'backend');
  }
  for (const [cid, c] of Object.entries(m.context)) {
    judge(`context.${cid}`, [c.source.op], c.access?.params !== undefined, c.access?.enforcedBy === 'backend');
  }
  return out;
}

/** CORDON_RECORD_ACCESS: enforce (the default) refuses such a manifest; warn only logs it. */
export function recordAccessMode(env: Env): 'enforce' | 'warn' {
  const v = (env.CORDON_RECORD_ACCESS ?? 'enforce').trim();
  if (v !== 'enforce' && v !== 'warn') throw new Error('CORDON_RECORD_ACCESS must be enforce or warn');
  return v;
}

/** At start-up: throws on a manifest that leaves record access open (or logs it, in warn mode). */
export function assertRecordAccess(env: Env, m: Manifest, warn: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): void {
  const problems = recordAccessProblems(m, apisFromEnv(env));
  if (problems.length === 0) return;
  const text = `The manifest does not say which records each person may reach:\n- ${problems.join('\n- ')}\nSee docs/record-access.md.`;
  if (recordAccessMode(env) === 'warn') warn(`cordon: CORDON_RECORD_ACCESS=warn, starting anyway. ${text}`);
  else throw new Error(text);
}
