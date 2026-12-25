// The console served by the whole proxy (one container, as the hosted control plane runs): its page gets
// a policy that lets it load its own script and style and call Cordon and the sign-in provider, while
// every API answer keeps the strict default-src 'none'. Before this, the proxy's own header replaced the
// page's and the browser refused the console's script: a blank page.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockBilling, createMockFlags, DEMO_FLAGS } from '@facet/adapters';
import { describe, expect, it } from 'vitest';
import { consoleCsp, serveConsole } from './console-files';
import { buildProxy, createDemoStack } from './index';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const mem = createMockFlags(DEMO_FLAGS);
const { engine } = await createDemoStack({ manifestText, backend: createMockBilling(), flags: { adapter: mem, write: async () => undefined } });
const env = { CORDON_PUBLIC_URL: 'https://cordon.example', CORDON_OIDC_ISSUER: 'https://acme.example/idp', CORDON_CONSOLE_CLIENT_ID: 'cordon-console' };

const app = await buildProxy({ engine });
const dir = mkdtempSync(join(tmpdir(), 'console-'));
mkdirSync(join(dir, 'assets'));
writeFileSync(join(dir, 'index.html'), '<!doctype html><script type="module" src="/assets/app.js"></script>');
writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
serveConsole(app, dir, env);

const directives = (csp: string | undefined) => Object.fromEntries((csp ?? '').split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

describe("the console's page policy inside the proxy", () => {
  it('lets the page load its own script and style and reach Cordon and the sign-in provider, and nothing else', async () => {
    const page = await app.inject('/');
    const csp = directives(page.headers['content-security-policy'] as string);
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['script-src']).toEqual(["'self'"]);
    expect(csp['connect-src']).toEqual(["'self'", 'https://cordon.example', 'https://acme.example']);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(page.headers['cache-control']).toBe('no-cache');
    // A page route of the app gets the same.
    expect((await app.inject('/widgets')).headers['content-security-policy']).toBe(page.headers['content-security-policy']);
    expect((await app.inject('/assets/app.js')).headers['cache-control']).toContain('immutable');
  });

  it('keeps every API answer as strict as before', async () => {
    const health = await app.inject('/healthz');
    expect(health.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(health.headers['cache-control']).toBe('no-store');
    expect((await app.inject({ method: 'POST', url: '/v1/render', payload: {} })).headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
  });

  it('adds only addresses that parse, as their origin', () => {
    expect(consoleCsp({ CORDON_PUBLIC_URL: 'not a url', CORDON_OIDC_ISSUER: "https://idp.example/x'; script-src *" })).toContain("connect-src 'self' https://idp.example;");
  });
});
