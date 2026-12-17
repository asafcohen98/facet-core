import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSpec, type ApiModel } from '@facet/spec-parser';
import { ManifestError, checkManifest, classifyField, draftManifest, driftFree, explain, parseManifest, ruleRef, type Manifest } from './index';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const spec = (f: string): ApiModel => parseSpec(JSON.parse(readFileSync(`${ROOT}specs/${f}`, 'utf8')) as unknown);
const halvard = spec('halvard.json');
const resource = (id: string) => {
  const r = halvard.resources.find((x) => x.id === id);
  if (r === undefined) throw new Error(id);
  return r;
};
const DIR = `${ROOT}config/manifests/halvard/`;
const approvedFiles = readdirSync(DIR).filter((f) => f.endsWith('.json'));
const approved = (name: string): Manifest => parseManifest(JSON.parse(readFileSync(`${DIR}${name}.json`, 'utf8')) as unknown, name);
const opts = { upstream: 'halvard', owner: 'pm@halvard.example', date: '2026-12-17' };

describe('field classification from the spec', () => {
  const f = (path: string, extra: { format?: string; description?: string; sensitive?: boolean } = {}) => classifyField({ path, sensitive: false, ...extra }).classification;
  it('finds secrets by spec flag and by name', () => {
    expect(f('anything', { sensitive: true })).toBe('secret');
    for (const n of ['password', 'api_key', 'client_secret', 'refresh_token', 'credentials.private_key']) expect(f(n), n).toBe('secret');
  });
  it('finds personal data by format, name and description', () => {
    expect(f('contact', { format: 'email' })).toBe('pii');
    for (const n of ['display_name', 'phone', 'owner', 'username', 'firstName']) expect(f(n), n).toBe('pii');
    expect(f('x', { description: 'The home address of the employee.' })).toBe('pii');
  });
  it('finds security-sensitive data', () => {
    expect(f('primary', { format: 'ipv4' })).toBe('security-sensitive');
    for (const n of ['cve', 'cvss', 'agent_version', 'risk_score', 'mac_address']) expect(f(n), n).toBe('security-sensitive');
    expect(f('detail', { description: 'May quote attacker-controlled content.' })).toBe('security-sensitive');
  });
  it('defaults everything else to internal, never public', () => {
    expect(f('department')).toBe('internal');
  });
  it('picks the most restrictive class when several match', () => {
    expect(f('token', { format: 'email' })).toBe('secret');
    expect(f('owner', { format: 'ipv4' })).toBe('pii');
  });
});

describe('drafts', () => {
  it('drafts a valid manifest for every resource of all four specs, with everything marked for review', () => {
    let n = 0;
    for (const file of ['halvard.json', 'wazuh-5.0.0.json', 'defectdojo-3.6.100.json', 'keycloak-26.8.3.json']) {
      for (const r of spec(file).resources) {
        const m = draftManifest(r, { ...opts, upstream: 'up' });
        expect(m.lifecycle.status).toBe('draft');
        expect(m.fields.every((x) => x.review === 'needs-review')).toBe(true);
        expect(m.actions.every((x) => x.review === 'needs-review')).toBe(true);
        expect(driftFree(checkManifest(m, r))).toBe(true);
        n += 1;
      }
    }
    expect(n).toBeGreaterThan(100);
  });
  it('takes business context from the spec text, and finds the undo action', () => {
    const m = draftManifest(resource('hosts'), opts);
    const iso = m.actions.find((a) => a.operationId === 'isolateHost');
    expect(iso?.purpose).toMatch(/^Network-contains the host/);
    expect(iso?.preconditions).toEqual(['Use during an active incident to stop lateral movement.']);
    expect(iso?.reversibility).toMatchObject({ reversible: 'yes', undoWith: 'releaseHost' });
    expect(iso?.policy.decision).toBe('approval');
    expect(m.fields.find((x) => x.path === 'owner')?.classification).toBe('pii');
    expect(m.fields.find((x) => x.path === 'ip')?.classification).toBe('security-sensitive');
  });
  it('reads "cannot be undone" as not reversible, and leaves unknowns unknown', () => {
    expect(draftManifest(resource('users'), opts).actions[0]?.reversibility.reversible).toBe('no');
    expect(draftManifest(resource('alerts'), opts).actions[0]?.reversibility.reversible).toBe('no');
  });
  it('is deny by default for non-destructive writes', () => {
    expect(draftManifest(resource('alerts'), opts).actions[0]?.policy.decision).toBe('block');
  });
});

describe('approved Halvard manifests', () => {
  it('exist for every Halvard resource, are valid and approved, and match the spec exactly', () => {
    expect(approvedFiles.map((f) => f.replace('.json', '')).sort()).toEqual(halvard.resources.map((r) => r.id).sort());
    for (const r of halvard.resources) {
      const m = approved(r.id);
      expect(m.lifecycle.status).toBe('approved');
      expect(checkManifest(m, r), r.id).toEqual({ unclassifiedFields: [], staleFields: [], unlistedActions: [], staleActions: [], relabelled: [] });
    }
  });
  it('explains the business context and leaves policies out', () => {
    const e = explain(approved('hosts'));
    expect(e.actions.find((a) => a.operationId === 'isolateHost')?.blastRadius).toMatch(/everyone using it/);
    expect(JSON.stringify(e)).not.toMatch(/partners-no-pii|mssp-partner|tier-0|maxRows/);
  });
  it('detects drift when the spec changes under an approved manifest', () => {
    const m = approved('hosts');
    const r = resource('hosts');
    const moved = { ...r, fields: [...r.fields.filter((f) => f.path !== 'ip'), { ...r.fields[0], path: 'mac' } as (typeof r.fields)[number]],
      actions: r.actions.map((a) => (a.operationId === 'releaseHost' ? { ...a, label: 'Un-isolate host' } : a)) };
    expect(checkManifest(m, moved)).toMatchObject({ unclassifiedFields: ['mac'], staleFields: ['ip'], relabelled: ['releaseHost'] });
  });
});

describe('schema guards', () => {
  const base = (): Record<string, unknown> => JSON.parse(readFileSync(`${DIR}users.json`, 'utf8')) as Record<string, unknown>;
  const issues = (doc: unknown): string[] => {
    try {
      parseManifest(doc);
      return [];
    } catch (e) {
      if (e instanceof ManifestError) return [...e.issues];
      throw e;
    }
  };
  it('accepts the approved file and rejects unknown keys anywhere', () => {
    expect(issues(base())).toEqual([]);
    expect(issues({ ...base(), surprise: 1 }).join()).toMatch(/Unrecognized key/);
    const m = base() as { render: Record<string, unknown> };
    expect(issues({ ...m, render: { ...m.render, allowAll: true } }).join()).toMatch(/Unrecognized key/);
  });
  it('refuses an approved manifest with items still needing review', () => {
    const m = base() as { fields: Record<string, unknown>[] };
    m.fields[0] = { ...m.fields[0], review: 'needs-review' };
    expect(issues(m).join()).toMatch(/still needs review/);
  });
  it('refuses duplicate rule ids, unknown undo actions, bad time zones and bad roles', () => {
    const m = base() as { render: { masks: unknown[]; copy: { id: string }[] }; actions: { reversibility: Record<string, unknown>; policy: Record<string, unknown> }[] };
    m.render.copy = [{ ...m.render.copy[0], id: 'auditors-no-pii' } as { id: string }];
    expect(issues(m).join()).toMatch(/used twice/);
    const a = base() as typeof m;
    a.actions[0] = { ...a.actions[0], reversibility: { reversible: 'yes', undoWith: 'nope' } } as (typeof a.actions)[number];
    expect(issues(a).join()).toMatch(/no action "nope"/);
    const t = base() as typeof m;
    (t.actions[0]?.policy.timeWindow as { window: { timeZone: string } }).window.timeZone = 'Mars/Olympus';
    expect(issues(t).join()).toMatch(/IANA/);
    const r = base() as typeof m;
    r.actions[0] = { ...r.actions[0], policy: { ...r.actions[0]?.policy, requesters: ['SOC Lead'] } } as (typeof r.actions)[number];
    expect(issues(r).join()).toMatch(/lowercase/);
  });
  it('refuses prototype keys in field paths', () => {
    const m = base() as { fields: Record<string, unknown>[] };
    m.fields[0] = { ...m.fields[0], path: 'a.__proto__' };
    expect(issues(m).join()).toMatch(/prototype/);
  });
  it('names rules for the audit log with the element version', () => {
    expect(ruleRef(approved('hosts'), 'partners-no-pii')).toBe('manifest:halvard.hosts@1.0.0#partners-no-pii');
  });
});
