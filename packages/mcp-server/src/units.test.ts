import { describe, expect, it } from 'vitest';
import { buildCatalog, cleanFilters, toolName } from './catalog';
import { REPO_ROOT } from './config';
import { allowedCall } from './gateway';
import { DEV_USERS, bearer, tokenAuthenticator, usersFromEnv } from './identity';
import { CONFIG_SLOT, appHtmlFor, elementConfig, loadCatalog, loadManifests } from './load';
import { join } from 'node:path';

describe('catalog', () => {
  const catalog = loadCatalog(REPO_ROOT, ['halvard']);

  it('keeps elements whose manifest forbids assistants out, with the manifest reason', () => {
    expect(catalog.excluded).toEqual([{ element: 'halvard.users', reason: 'Personal data about employees is not shown inside AI assistants.' }]);
  });

  it('skips manifests that are not approved', () => {
    const manifests = loadManifests(join(REPO_ROOT, 'config'), 'halvard').map((m) => m.element === 'halvard.hosts' ? { ...m, lifecycle: { ...m.lifecycle, status: 'draft' as const } } : m);
    const c = buildCatalog({ manifests, resources: [], approvals: false });
    expect(c.tools).toEqual([]);
    expect(c.excluded.find((e) => e.element === 'halvard.hosts')?.reason).toBe('manifest status is draft');
  });

  it('names tools for MCP and keeps only declared, well-typed filter values', () => {
    expect(toolName('halvard.alerts')).toBe('halvard_alerts');
    const alerts = catalog.tools.find((t) => t.element === 'halvard.alerts')!;
    expect(cleanFilters(alerts, { severity: 'critical', hostname: 'acme-mac-0007', limit: 5000, cursor: 'x', status: 'nonsense' })).toEqual({ severity: 'critical', hostname: 'acme-mac-0007' });
    const hosts = catalog.tools.find((t) => t.element === 'halvard.hosts')!;
    expect(cleanFilters(hosts, { min_risk: 70 })).toEqual({ min_risk: '70' });
    expect(cleanFilters(hosts, { min_risk: '70' })).toEqual({});
    expect(cleanFilters(hosts, null)).toEqual({});
  });
});

describe('gateway call allowlist', () => {
  it.each([
    ['GET', '/v1/elements/halvard.alerts'],
    ['GET', '/v1/elements/halvard.alerts/mapping'],
    ['GET', '/v1/upstreams/halvard/alerts?severity=critical&limit=100'],
    ['GET', '/v1/upstreams/halvard/hosts/hst_a1'],
    ['POST', '/v1/actions'],
    ['GET', '/v1/approvals'],
    ['GET', '/v1/approvals?status=pending'],
    ['POST', '/v1/approvals/0f000000-0000-4000-8000-000000000001/approve'],
  ])('allows %s %s', (m, p) => expect(allowedCall(m, p)).toBe(true));

  it.each([
    ['POST', '/v1/elements/halvard.alerts'],
    ['GET', '/v1/actions'],
    ['GET', '/v1/audit'],
    ['GET', '/v1/audit/verify'],
    ['POST', '/v1/sessions'],
    ['POST', '/v1/sessions/revoke'],
    ['GET', '/v1/export/halvard/hosts'],
    ['GET', '/v1/upstreams/halvard/../../v1/audit'],
    ['GET', '/v1/upstreams/halvard/%2e%2e/%2e%2e/v1/audit'],
    ['GET', '/v1/upstreams/halvard/hosts%2f..%2f..'],
    ['GET', '/v1/upstreams/halvard/%E0%A4%A'],
    ['GET', 'http://evil.test/v1/approvals'],
    ['GET', '//evil.test/v1/approvals'],
    ['GET', '/v1/approvals?status=pending&x=1'],
    ['DELETE', '/v1/approvals'],
  ])('refuses %s %s', (m, p) => expect(allowedCall(m, p)).toBe(false));
});

describe('identity', () => {
  it('parses bearer headers strictly', () => {
    expect(bearer('Bearer abc')).toBe('abc');
    expect(bearer('bearer abc')).toBeUndefined();
    expect(bearer('Bearer a b')).toBeUndefined();
    expect(bearer(undefined)).toBeUndefined();
  });

  it('looks tokens up exactly', () => {
    const auth = tokenAuthenticator(DEV_USERS);
    expect(auth('fct_mcp_dev_analyst_local_only')?.role).toBe('analyst');
    expect(auth('fct_mcp_dev_analyst_local_onlyX')).toBeUndefined();
    expect(auth('')).toBeUndefined();
    expect(auth(undefined)).toBeUndefined();
  });

  it('reads extra users from the environment and can turn the development users off', () => {
    const users = usersFromEnv({ FACET_MCP_DEV_USERS: 'off', FACET_MCP_USERS: JSON.stringify({ 'a-token-of-at-least-24-chars': { tenantId: 't', userId: 'u', role: 'r' } }) });
    expect(Object.keys(users)).toEqual(['a-token-of-at-least-24-chars']);
    expect(() => usersFromEnv({ FACET_MCP_USERS: JSON.stringify({ short: { tenantId: 't', userId: 'u', role: 'r' } }) })).toThrow();
    expect(() => usersFromEnv({ FACET_MCP_USERS: JSON.stringify({ 'a-token-of-at-least-24-chars': { tenantId: 't' } }) })).toThrow();
  });
});

describe('app html', () => {
  it('embeds the element config as inert JSON', () => {
    const tool = { name: 'x', element: 'x.y', title: '</script><script>alert(1)</script>', description: '', resourceUri: 'ui://facet/x.y', resourceDescription: '', filters: [] };
    const tag = elementConfig(tool);
    expect(tag).not.toContain('</script><script>');
    expect(JSON.parse(/>(.*)<\/script>$/.exec(tag)![1]!)).toMatchObject({ title: tool.title });
    expect(appHtmlFor(`<head>${CONFIG_SLOT}</head>`)(tool)).toContain('id="facet-element-config"');
    expect(() => appHtmlFor('<head></head>')).toThrow(/config slot/);
  });
});
