import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyStackFile, describeStack, exportStack, parseStack, stackEnv } from './stack';

const minimal = `version: 1
product: Acme Billing
frontend: [{ name: Acme, framework: react, app: apps/acme }]
api:
  url: https://api.acme.example
  openapi: /config/openapi.yaml
  auth: { kind: client-credentials, tokenUrl: https://login.acme.example/token, clientId: cordon, clientSecret: "\${BACKEND_SECRET}" }
signIn: { kind: oidc, issuer: https://login.acme.example/, jwksUrl: https://login.acme.example/jwks, audience: cordon, tenantClaim: org_id, rolesClaim: roles }
policy: { kind: opa, url: http://opa:8181, token: "\${OPA_TOKEN}" }
store: { kind: postgres, url: "\${DB}" }
agents: { mcpUrl: https://mcp.acme.example/mcp, hosts: [claude, chatgpt] }
audit:
  retentionDays: 30
  webhooks: { northwind: { url: https://siem.northwind.example/in, secret: "\${NW_SECRET}" } }
tenants: [northwind]
`;
const secrets = { BACKEND_SECRET: 's1', OPA_TOKEN: 's2', DB: 'postgres://db', NW_SECRET: 's3' };

describe('the stack file', () => {
  it('stands for the settings the proxy reads, with secrets taken from the environment', () => {
    const env = stackEnv(parseStack(minimal), secrets);
    expect(env).toMatchObject({
      CORDON_BACKEND_URL: 'https://api.acme.example', CORDON_BACKEND_AUTH: 'client-credentials', CORDON_BACKEND_CLIENT_SECRET: 's1',
      CORDON_IDENTITY_PROVIDER: 'oidc', CORDON_OIDC_TENANT_CLAIM: 'org_id', CORDON_POLICY_PROVIDER: 'opa', CORDON_OPA_TOKEN: 's2',
      FACET_STORE: 'postgres', DATABASE_URL: 'postgres://db', CORDON_AGENT_HOSTS: 'claude,chatgpt', CORDON_SNAPSHOT_RETENTION_DAYS: '30', FACET_TENANTS: 'northwind',
    });
    expect(JSON.parse(env.CORDON_AUDIT_WEBHOOKS ?? '{}')).toEqual({ northwind: { url: 'https://siem.northwind.example/in', secret: 's3' } });
  });

  it('refuses a secret written into the file, and names a reference the environment lacks', () => {
    expect(() => parseStack(minimal.replace('"${OPA_TOKEN}"', 'plain-token'))).toThrow(/policy.token: a secret goes in as an \$\{ENV_VAR\} reference/);
    expect(() => stackEnv(parseStack(minimal), { ...secrets, DB: undefined } as Record<string, string | undefined>)).toThrow(/store.url: DB is not set/);
    expect(() => parseStack(minimal.replace('framework: react', 'framework: ember'))).toThrow(/frontend.0.framework/);
  });

  it('fills in only what the environment does not set', () => {
    const env: Record<string, string | undefined> = { CORDON_STACK: '/x/cordon.yaml', CORDON_BACKEND_URL: 'https://override.example', ...secrets };
    expect(applyStackFile(env, () => minimal)).toBe('/x/cordon.yaml');
    expect(env.CORDON_BACKEND_URL).toBe('https://override.example');
    expect(env.CORDON_OIDC_ISSUER).toBe('https://login.acme.example/');
    expect(applyStackFile({}, () => minimal)).toBeUndefined();
  });

  it('describes the setup for the console without any secret', () => {
    const env = stackEnv(parseStack(minimal), secrets);
    const v = describeStack(env, '/x/cordon.yaml');
    expect(v.product).toBe('Acme Billing');
    expect(v.source).toEqual({ kind: 'file', path: '/x/cordon.yaml' });
    expect(v.parts.map((p) => p.id)).toEqual(['frontend', 'api', 'signIn', 'policy', 'flags', 'store', 'agents', 'audit']);
    expect(v.agents).toEqual({ mcpUrl: 'https://mcp.acme.example/mcp', hosts: ['claude', 'chatgpt'] });
    expect(v.frontend).toEqual([{ name: 'Acme', framework: 'react', app: 'apps/acme' }]);
    const text = JSON.stringify(v);
    for (const s of Object.values(secrets)) expect(text).not.toContain(s);
  });

  it('writes a stack file for an install set up by environment settings, which reads back the same', () => {
    const env = { ...stackEnv(parseStack(minimal), secrets), ...secrets, CORDON_BACKEND_CLIENT_SECRET: 's1' };
    const text = exportStack(env);
    for (const s of ['s1', 's2', 's3', 'postgres://db']) expect(text).not.toContain(s);
    const again = stackEnv(parseStack(text), { ...secrets, CORDON_BACKEND_CLIENT_SECRET: 's1', CORDON_OPA_TOKEN: 's2', DATABASE_URL: 'postgres://db' });
    expect(again.CORDON_OIDC_ISSUER).toBe('https://login.acme.example/');
    expect(again.CORDON_BACKEND_CLIENT_SECRET).toBe('s1');
    expect(again.DATABASE_URL).toBe('postgres://db');
  });

  it("reads the demo company's file", () => {
    const text = readFileSync(fileURLToPath(new URL('../../../config/cordon.demo.yaml', import.meta.url)), 'utf8');
    const v = describeStack(stackEnv(parseStack(text), { BILLING_SERVICE_KEY: 'k' }), 'config/cordon.demo.yaml');
    expect(v.frontend.map((f) => f.framework)).toEqual(['react', 'react', 'vue', 'svelte', 'angular']);
    expect(v.tenants).toEqual(['northwind', 'globex']);
  });
});
