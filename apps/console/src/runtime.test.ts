import { describe, expect, it } from 'vitest';
import { parseRuntimeConfig, runtimeConfig } from './runtime';

const served = (body: string, type = 'application/json') => (async () => new Response(body, { headers: { 'content-type': type } })) as typeof fetch;

describe('console runtime settings', () => {
  it('reads the proxy and the company IdP from the served file', () => {
    expect(parseRuntimeConfig({ proxyUrl: 'https://cordon.acme.example/', oidcIssuer: 'https://sso.acme.example/realms/acme', oidcClientId: 'cordon-console', oidcScope: '', oidcToken: '' })).toEqual({
      proxyUrl: 'https://cordon.acme.example',
      sso: { issuer: 'https://sso.acme.example/realms/acme', clientId: 'cordon-console', scope: 'openid profile email', token: 'access_token' },
    });
  });

  it('ignores what is empty or not a web address, so the build settings stay', () => {
    expect(parseRuntimeConfig({ proxyUrl: '', oidcIssuer: 'javascript:alert(1)', oidcClientId: 'x' })).toEqual({});
    expect(parseRuntimeConfig({ proxyUrl: 'https://p.example', oidcIssuer: 'https://idp.example' })).toEqual({ proxyUrl: 'https://p.example' });
    expect(parseRuntimeConfig(null)).toEqual({});
  });

  it('falls back when the file is missing or the dev server answers with the app page', async () => {
    expect(await runtimeConfig(served('<!doctype html>', 'text/html'))).toEqual({});
    expect(await runtimeConfig((async () => { throw new Error('offline'); }) as typeof fetch)).toEqual({});
    expect(await runtimeConfig(served('{"proxyUrl":"http://localhost:4000"}'))).toEqual({ proxyUrl: 'http://localhost:4000' });
  });
});
