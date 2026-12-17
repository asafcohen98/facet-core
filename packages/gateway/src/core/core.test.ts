import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseSpec } from '@facet/spec-parser';
import { SignJWT, UnsecuredJWT } from 'jose';
import { canonicalJson } from './canonical';
import { GENESIS_HASH, chainNext, verifyChain, type AuditEntry, type AuditEvent } from './audit';
import { LocalFileKms, decryptSecret, encryptSecret } from './kms';
import { generatePem, loadSigningKeys } from './keys';
import { issueSession, verifySession, SessionError, type Session } from './sessions';
import { UpstreamCatalog, buildPath, filterQuery, CatalogError } from './catalog';
import { decideAction, loadPolicy, outsideWindow, PolicyError } from './policy';
import type { Viewer } from './render';
import { loadManifests } from '../upstreams';
import { canDecide, requestHash, signApproval, verifyApproval, type Approval } from './approvals';
import { MemoryRateLimiter } from './ratelimit';

const root = new URL('../../../../', import.meta.url);
const halvardSpec = JSON.parse(readFileSync(new URL('specs/halvard.json', root), 'utf8')) as unknown;
const policyText = readFileSync(new URL('config/policies/halvard.yaml', root), 'utf8');
const catalog = new UpstreamCatalog('halvard', parseSpec(halvardSpec));
const manifests = loadManifests(new URL('.', root).pathname, 'halvard');
const policy = loadPolicy(policyText, catalog, manifests);
const keys = await (async () => { const p = generatePem(); return loadSigningKeys(p.privatePem, p.publicPem); })();
const T = 'aaaaaaaa-0000-4000-8000-000000000001';

const session = (over: Partial<Session> = {}): Session => ({
  jti: 'j', vendorId: 'v', tenantId: T, userId: 'ana', role: 'analyst', elements: ['halvard.hosts', 'halvard.alerts'], surface: 'web', issuedAt: 0, expiresAt: 600, ...over,
});

describe('canonical JSON', () => {
  it('sorts keys and drops undefined, so equal values hash equally', () => {
    expect(canonicalJson({ b: 1, a: [true, null, { d: 'x', c: undefined }] })).toBe('{"a":[true,null,{"d":"x"}],"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(() => canonicalJson({ n: Number.NaN })).toThrow();
  });
});

describe('audit chain', () => {
  const ev = (action: string, i: number): AuditEvent => ({ tenantId: T, at: `2026-12-17T10:00:0${String(i)}Z`, actor: { type: 'user', id: 'ana', role: 'analyst' }, action, decision: 'allow', rule: 'r' });
  const build = (n: number): AuditEntry[] => {
    const out: AuditEntry[] = [];
    for (let i = 0; i < n; i++) out.push(chainNext(out.at(-1), ev(`e${String(i)}`, i)));
    return out;
  };
  it('links each entry to the previous one from a genesis hash', () => {
    const c = build(3);
    expect(c[0]?.prevHash).toBe(GENESIS_HASH);
    expect(c[1]?.prevHash).toBe(c[0]?.hash);
    expect(verifyChain(c, T)).toEqual({ ok: true, count: 3, head: c[2]?.hash });
    expect(verifyChain([], T)).toEqual({ ok: true, count: 0, head: GENESIS_HASH });
  });
  it('detects an edited entry', () => {
    const c = build(4);
    const tampered = c.map((e) => (e.seq === 2 ? { ...e, decision: 'block' as const } : e));
    expect(verifyChain(tampered, T)).toMatchObject({ ok: false, brokenAt: 2, reason: 'entry content does not match its hash' });
  });
  it('detects an edited entry whose hash was recomputed (the next link breaks)', () => {
    const c = build(4);
    const { hash: _h, ...rest } = { ...c[1], action: 'nothing-happened' } as AuditEntry;
    const forged = chainNext(c[0], { ...rest });
    expect(verifyChain([c[0], forged, c[2], c[3]] as AuditEntry[], T)).toMatchObject({ ok: false, brokenAt: 3 });
  });
  it('detects deleted, reordered and foreign entries', () => {
    const c = build(4);
    expect(verifyChain([c[0], c[2], c[3]] as AuditEntry[], T)).toMatchObject({ ok: false, brokenAt: 3 });
    expect(verifyChain([c[1], c[0]] as AuditEntry[], T)).toMatchObject({ ok: false, brokenAt: 2 });
    expect(verifyChain(c, 'other-tenant')).toMatchObject({ ok: false, brokenAt: 1, reason: 'entry belongs to another tenant' });
  });
});

describe('envelope encryption', () => {
  const kms = LocalFileKms.fromKey(randomBytes(32));
  it('round-trips and never stores the plaintext', async () => {
    const s = await encryptSecret(kms, T, 'halvard', 'hv_secret_value');
    expect(JSON.stringify(s)).not.toContain('hv_secret_value');
    expect(await decryptSecret(kms, T, 'halvard', s)).toBe('hv_secret_value');
  });
  it('is bound to the tenant and the secret name', async () => {
    const s = await encryptSecret(kms, T, 'halvard', 'x');
    await expect(decryptSecret(kms, 'bbbbbbbb-0000-4000-8000-000000000002', 'halvard', s)).rejects.toThrow();
    await expect(decryptSecret(kms, T, 'wazuh', s)).rejects.toThrow();
  });
  it('fails on tampering and on another master key', async () => {
    const s = await encryptSecret(kms, T, 'halvard', 'x');
    const flipped = Buffer.from(s.ciphertext, 'base64');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    await expect(decryptSecret(kms, T, 'halvard', { ...s, ciphertext: flipped.toString('base64') })).rejects.toThrow();
    await expect(decryptSecret(LocalFileKms.fromKey(randomBytes(32)), T, 'halvard', s)).rejects.toThrow();
  });
  it('rejects a truncated authentication tag, on the secret and on the wrapped key', async () => {
    const s = await encryptSecret(kms, T, 'halvard', 'x');
    const short = Buffer.from(s.tag, 'base64').subarray(0, 4).toString('base64');
    await expect(decryptSecret(kms, T, 'halvard', { ...s, tag: short })).rejects.toThrow(/tag size/);
    const w = JSON.parse(s.wrappedKey) as { tag: string };
    const wrappedShort = JSON.stringify({ ...w, tag: Buffer.from(w.tag, 'base64').subarray(0, 4).toString('base64') });
    await expect(decryptSecret(kms, T, 'halvard', { ...s, wrappedKey: wrappedShort })).rejects.toThrow(/tag size/);
  });
  it('rejects a master key of the wrong size', () => {
    expect(() => LocalFileKms.fromKey(randomBytes(16))).toThrow();
  });
});

describe('element sessions', () => {
  const req = { vendorId: 'v1', tenantId: T, userId: 'ana@acme', role: 'analyst', elements: ['halvard.hosts'], surface: 'web' as const };
  it('issues a token that verifies into the same session', async () => {
    const { token, session: s } = await issueSession(keys, req);
    expect(await verifySession(keys, token)).toEqual(s);
    expect(s.expiresAt - s.issuedAt).toBe(600);
  });
  it('rejects lifetimes outside 5 to 15 minutes, bad roles and empty element lists', async () => {
    await expect(issueSession(keys, { ...req, ttlSeconds: 3600 })).rejects.toThrow(SessionError);
    await expect(issueSession(keys, { ...req, ttlSeconds: 60 })).rejects.toThrow(SessionError);
    await expect(issueSession(keys, { ...req, role: 'Admin; drop' })).rejects.toThrow(SessionError);
    await expect(issueSession(keys, { ...req, elements: [] })).rejects.toThrow(SessionError);
  });
  it('rejects expired, forged, unsigned and other-key tokens', async () => {
    const now = Date.now();
    const { token } = await issueSession(keys, req, now);
    await expect(verifySession(keys, token, now + 11 * 60_000)).rejects.toThrow(SessionError);
    const [h, p] = token.split('.');
    const payload = JSON.parse(Buffer.from(p ?? '', 'base64url').toString()) as Record<string, unknown>;
    const forgedPayload = Buffer.from(JSON.stringify({ ...payload, tid: 'bbbbbbbb-0000-4000-8000-000000000002' })).toString('base64url');
    await expect(verifySession(keys, `${h ?? ''}.${forgedPayload}.${token.split('.')[2] ?? ''}`)).rejects.toThrow(SessionError);
    const unsigned = new UnsecuredJWT(payload).encode();
    await expect(verifySession(keys, unsigned)).rejects.toThrow(SessionError);
    const other = await (async () => { const p2 = generatePem(); return loadSigningKeys(p2.privatePem, p2.publicPem); })();
    const { token: foreign } = await issueSession(other, req);
    await expect(verifySession(keys, foreign)).rejects.toThrow(SessionError);
  });
  it('rejects a correctly signed token with a lifetime longer than 15 minutes', async () => {
    const iat = Math.floor(Date.now() / 1000);
    const long = await new SignJWT({ vid: 'v', tid: T, rol: 'analyst', els: ['halvard.hosts'], srf: 'web' })
      .setProtectedHeader({ alg: 'Ed25519', kid: keys.kid, typ: 'facet-session+jwt' })
      .setIssuer('facet-gateway').setAudience('facet-element').setSubject('ana').setJti('x').setIssuedAt(iat).setExpirationTime(iat + 86_400)
      .sign(keys.privateKey);
    await expect(verifySession(keys, long)).rejects.toThrow(SessionError);
  });
  it('publishes the public key only', () => {
    expect(keys.jwks.keys[0]).toMatchObject({ kty: 'OKP', crv: 'Ed25519', alg: 'Ed25519', kid: keys.kid });
    expect(keys.jwks.keys[0]).not.toHaveProperty('d');
  });
});

describe('catalog: only what the spec defines', () => {
  it('groups operations into elements and matches reads', () => {
    expect([...catalog.elements].sort()).toEqual(['halvard.alerts', 'halvard.hosts', 'halvard.users', 'halvard.vulnerabilities']);
    expect(catalog.matchRead('/hosts')?.read.element).toBe('halvard.hosts');
    expect(catalog.matchRead('/hosts/hst_1')).toMatchObject({ params: { id: 'hst_1' } });
    expect(catalog.matchRead('/admin')).toBeUndefined();
    expect(catalog.matchRead('/hosts/hst_1/isolate')).toBeUndefined();
  });
  it('refuses traversal and odd parameter values', () => {
    expect(() => catalog.matchRead('/hosts/..')).toThrow(CatalogError);
    expect(() => catalog.matchRead('/hosts/%2E%2E')).toThrow(CatalogError);
    expect(() => catalog.matchRead('/hosts/a%2Fb')).toThrow(CatalogError);
    expect(() => catalog.matchRead('/hosts/%E0%A4%A')).toThrow(CatalogError);
    expect(catalog.matchRead('//hosts')).toBeUndefined();
  });
  it('builds paths from templates and filters query parameters to the declared ones', () => {
    expect(buildPath('/hosts/{id}/isolate', { id: 'hst_1' })).toBe('/hosts/hst_1/isolate');
    expect(() => buildPath('/hosts/{id}/isolate', {})).toThrow(CatalogError);
    expect(() => buildPath('/hosts/{id}/isolate', { id: '../users' })).toThrow(CatalogError);
    expect(() => buildPath('/hosts/{id}/isolate', { id: 'a', extra: 'b' })).toThrow(CatalogError);
    const op = catalog.matchRead('/alerts')?.read.operation;
    if (op === undefined) throw new Error('alerts');
    expect(filterQuery(op, { severity: 'high', admin: 'true', limit: '5' }).toString()).toBe('severity=high&limit=5');
    expect(() => filterQuery(op, { severity: ['a', 'b'] })).toThrow(CatalogError);
  });
});

describe('write policy', () => {
  const entry = (id: string) => catalog.action(id) ?? (() => { throw new Error(id); })();
  const viewer = (over: Partial<Viewer> = {}): Viewer => ({ tenantId: T, role: 'analyst', surface: 'web', tier: 'enterprise', dataResidency: 'eu-west', ...over });
  // Thursday 17 December 2026, 10:00 in London; Sunday 20 December 2026, 10:00 in London.
  const weekday = Date.parse('2026-12-17T10:00:00Z');
  const sunday = Date.parse('2026-12-20T10:00:00Z');
  const ref = (element: string, rule: string) => `manifest:${element}@1.0.0#${rule}`;

  it('takes each action rule from its approved manifest', () => {
    expect(policy.actions.isolateHost).toMatchObject({ decision: 'approval', approvers: ['soc-lead'], rule: ref('halvard.hosts', 'action:isolateHost') });
    expect(policy.actions.releaseHost?.approvers).toEqual(['soc-lead']);
    expect(Object.keys(policy.manifests).sort()).toEqual(['halvard.alerts', 'halvard.hosts', 'halvard.users', 'halvard.vulnerabilities']);
  });
  it('decides from the manifest, with the rule that decided', () => {
    expect(decideAction(policy, entry('isolateHost'), session(), viewer(), weekday)).toMatchObject({ decision: 'approval', rule: ref('halvard.hosts', 'action:isolateHost'), approvers: ['soc-lead'] });
    expect(decideAction(policy, entry('resolveAlert'), session(), viewer(), weekday)).toMatchObject({ decision: 'allow', rule: ref('halvard.alerts', 'action:resolveAlert') });
    expect(decideAction(policy, entry('revokeUserSessions'), session({ elements: ['halvard.users'] }), viewer(), weekday))
      .toMatchObject({ decision: 'block', rule: ref('halvard.users', 'action:revokeUserSessions:requesters'), reason: 'Only soc-lead may run this action.' });
  });
  it('packages actions by plan (principle 9)', () => {
    expect(decideAction(policy, entry('isolateHost'), session(), viewer({ tier: 'standard' }), weekday))
      .toMatchObject({ decision: 'block', rule: ref('halvard.hosts', 'action:isolateHost:audience'), reason: 'Containing hosts from your own tools is part of the Enterprise plan.' });
  });
  it('denies an action outside its time window, and says when it is allowed', () => {
    const lead = session({ role: 'soc-lead', elements: ['halvard.users'] });
    expect(decideAction(policy, entry('revokeUserSessions'), lead, viewer({ role: 'soc-lead' }), weekday)).toMatchObject({ decision: 'approval' });
    const d = decideAction(policy, entry('revokeUserSessions'), lead, viewer({ role: 'soc-lead' }), sunday);
    expect(d).toMatchObject({ decision: 'block', rule: ref('halvard.users', 'action:revokeUserSessions:time-window') });
    expect(d.reason).toMatch(/mon, tue, wed, thu, fri, 06:00 to 22:00 \(Europe\/London\)/);
    expect(outsideWindow(policy, 'revokeUserSessions', weekday)).toBeUndefined();
    expect(outsideWindow(policy, 'revokeUserSessions', sunday)?.rule).toBe(ref('halvard.users', 'action:revokeUserSessions:time-window'));
  });
  it('never offers an action on an element the viewer may not see', () => {
    const lead = session({ role: 'soc-lead', elements: ['halvard.users'] });
    expect(decideAction(policy, entry('revokeUserSessions'), lead, viewer({ role: 'soc-lead', surface: 'mcp' }), weekday)).toMatchObject({ decision: 'block', rule: ref('halvard.users', 'no-ai-assistants') });
  });
  it('blocks actions of elements the session does not hold', () => {
    expect(decideAction(policy, entry('revokeUserSessions'), session({ role: 'soc-lead' }), viewer(), weekday)).toMatchObject({ decision: 'block', rule: 'session:element-not-granted' });
  });
  it('without an approved manifest the element and its actions are unavailable', () => {
    const bare = loadPolicy('version: 1\nupstream: halvard\ndefaults:\n  approvers: [soc-lead]\n', catalog);
    expect(decideAction(bare, entry('isolateHost'), session(), viewer(), weekday)).toMatchObject({ decision: 'block', rule: 'manifest:not-approved' });
  });
  it('falls back to deny by default for writes a manifest does not list', () => {
    const hosts = manifests.find((m) => m.element === 'halvard.hosts');
    const alerts = manifests.find((m) => m.element === 'halvard.alerts');
    if (hosts === undefined || alerts === undefined) throw new Error('manifests');
    const partial = loadPolicy(policyText, catalog, [{ ...hosts, actions: [] }, { ...alerts, actions: [] }]);
    expect(decideAction(partial, entry('isolateHost'), session(), viewer(), weekday)).toMatchObject({ decision: 'approval', rule: 'default:destructive-verb:isolate' });
    expect(decideAction(partial, entry('resolveAlert'), session(), viewer(), weekday)).toMatchObject({ decision: 'block', rule: 'default:deny-unlisted-write' });
  });
  it('refuses manifests that do not match the spec or are not approved', () => {
    const hosts = manifests.find((m) => m.element === 'halvard.hosts');
    if (hosts === undefined) throw new Error('hosts');
    expect(() => loadPolicy(policyText, catalog, [{ ...hosts, lifecycle: { ...hosts.lifecycle, status: 'draft' } }])).toThrow(/drafts are never served/);
    expect(() => loadPolicy(policyText, catalog, [{ ...hosts, element: 'halvard.nothing' }])).toThrow(/no such element/);
    expect(() => loadPolicy(policyText, catalog, [hosts, hosts])).toThrow(/listed twice/);
    const relabelled = { ...hosts, actions: hosts.actions.map((a) => ({ ...a, label: 'Do something else' })) };
    expect(() => loadPolicy(policyText, catalog, [relabelled])).toThrow(/labels changed/);
    const detailOnly = { ...hosts, render: { ...hosts.render, rowScopes: [{ id: 'by-agent', when: {}, keep: [{ field: 'agent_version', op: 'ne' as const, value: 'x' }], reason: 'r' }] } };
    expect(() => loadPolicy(policyText, catalog, [detailOnly])).toThrow(/filters on "agent_version", which the list does not return/);
    const stale = { ...hosts, actions: [...hosts.actions, { ...hosts.actions[0]!, operationId: 'wipeHost' }] };
    expect(() => loadPolicy(policyText, catalog, [stale])).toThrow(/no longer in the spec/);
  });
  it.each([
    ['actions in the YAML', 'version: 1\nupstream: halvard\nactions:\n  resolveAlert: { decision: allow }\n', /actions now live in element manifests/],
    ['unknown key', 'version: 1\nupstream: halvard\neveryone: true\n', /unknown key/],
    ['unknown default', 'version: 1\nupstream: halvard\ndefaults:\n  everyone: true\n', /unknown key/],
    ['bad TTL', 'version: 1\nupstream: halvard\ndefaults:\n  approval_ttl_seconds: 5\n', /approval_ttl_seconds/],
    ['wrong upstream', 'version: 1\nupstream: wazuh\n', /upstream must be/],
    ['YAML aliases', 'version: 1\nupstream: halvard\nx: &a [1]\ny: *a\n', /YAML|unknown key/],
  ])('rejects %s', (_n, text, msg) => {
    expect(() => loadPolicy(text, catalog)).toThrow(PolicyError);
    expect(() => loadPolicy(text, catalog)).toThrow(msg);
  });
});

describe('approvals', () => {
  const base = {
    tenantId: T, upstream: 'halvard', operationId: 'isolateHost', label: 'Isolate host', element: 'halvard.hosts',
    pathParams: { id: 'hst_1' }, body: { reason: 'beaconing' }, requestedBy: { userId: 'ana', role: 'analyst' },
    requestedAt: '2026-12-17T10:00:00.000Z', expiresAt: '2026-12-18T10:00:00.000Z', approvers: ['soc-lead'], rule: 'policy:halvard#isolateHost',
  };
  const pending: Approval = { ...base, id: 'apr_1', requestHash: requestHash(base), status: 'pending' };
  const now = Date.parse('2026-12-17T11:00:00Z');
  it('only an approver role other than the requester may decide, while pending and not expired', () => {
    expect(canDecide(pending, { userId: 'sam', role: 'soc-lead' }, now)).toEqual({ ok: true });
    expect(canDecide(pending, { userId: 'ana', role: 'soc-lead' }, now)).toMatchObject({ ok: false, rule: 'approval:no-self-approval' });
    expect(canDecide(pending, { userId: 'bob', role: 'analyst' }, now)).toMatchObject({ ok: false, rule: 'approval:role-not-approver' });
    expect(canDecide({ ...pending, status: 'executed' }, { userId: 'sam', role: 'soc-lead' }, now)).toMatchObject({ ok: false, status: 409 });
    expect(canDecide(pending, { userId: 'sam', role: 'soc-lead' }, Date.parse('2026-12-19T00:00:00Z'))).toMatchObject({ ok: false, status: 410 });
  });
  it('signs the approval and refuses a request changed after approval', async () => {
    const decidedAt = '2026-12-17T11:00:00.000Z';
    const approved: Approval = { ...pending, status: 'approved', decidedBy: { userId: 'sam', role: 'soc-lead' }, decidedAt, signature: await signApproval(keys, 'apr_1', pending.requestHash, 'sam', decidedAt) };
    expect(await verifyApproval(keys, approved)).toBe(true);
    expect(await verifyApproval(keys, { ...approved, pathParams: { id: 'dc-01' } })).toBe(false);
    expect(await verifyApproval(keys, { ...approved, body: { reason: 'x' } })).toBe(false);
    expect(await verifyApproval(keys, { ...approved, decidedBy: { userId: 'ana', role: 'soc-lead' } })).toBe(false);
    expect(await verifyApproval(keys, { ...approved, status: 'pending' })).toBe(false);
  });
});

describe('rate limiter', () => {
  it('allows up to the limit per window, then resets', async () => {
    let t = 0;
    const rl = new MemoryRateLimiter(() => t);
    for (let i = 0; i < 3; i++) expect((await rl.hit('s', 3, 1000)).allowed).toBe(true);
    expect(await rl.hit('s', 3, 1000)).toMatchObject({ allowed: false, remaining: 0 });
    expect((await rl.hit('other', 3, 1000)).allowed).toBe(true);
    t = 1000;
    expect((await rl.hit('s', 3, 1000)).allowed).toBe(true);
  });
});
