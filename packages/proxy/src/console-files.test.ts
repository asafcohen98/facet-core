import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { consoleConfig, resolveConsolePath, serveConsole } from './console-files';

const build = () => {
  const dir = mkdtempSync(join(tmpdir(), 'console-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Cordon</title>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  const app = Fastify();
  app.get('/v1/ping', async () => ({ ok: true }));
  serveConsole(app, dir, { CORDON_PUBLIC_URL: 'https://cordon.example', CORDON_OIDC_ISSUER: 'https://acme.example/idp', CORDON_CONSOLE_CLIENT_ID: 'cordon-console', DATABASE_URL: 'postgres://secret' });
  return { app, dir };
};

describe('the console served by the proxy', () => {
  it('serves the app, its assets and its settings, and leaves the API alone', async () => {
    const { app } = build();
    expect((await app.inject('/v1/ping')).json()).toEqual({ ok: true });
    const index = await app.inject('/');
    expect(index.headers['content-type']).toContain('text/html');
    expect(index.headers['x-frame-options']).toBe('DENY');
    expect((await app.inject('/approvals')).body).toContain('<title>Cordon</title>');
    const js = await app.inject('/assets/app.js');
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.headers['cache-control']).toContain('immutable');
    const config = await app.inject('/cordon-config.json');
    expect(config.json()).toEqual({ proxyUrl: 'https://cordon.example', oidcIssuer: 'https://acme.example/idp', oidcClientId: 'cordon-console', oidcScope: '', oidcToken: '' });
    expect(config.body).not.toContain('secret');
  });

  it('never leaves the build folder, and answers 404 for a missing file or another method', async () => {
    const { app, dir } = build();
    expect(resolveConsolePath(dir, '/../../etc/passwd')).toBeUndefined();
    expect(resolveConsolePath(dir, '/assets/app.js')).toBe(join(dir, 'assets', 'app.js'));
    expect(resolveConsolePath(dir, '/%2e%2e/%2e%2e/etc/passwd')).toBeUndefined();
    expect((await app.inject('/%2e%2e/secret')).body).toContain('<title>Cordon</title>');
    expect((await app.inject('/assets/missing.js')).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/anything' })).statusCode).toBe(404);
    expect(consoleConfig({}).proxyUrl).toBe('');
  });
});
