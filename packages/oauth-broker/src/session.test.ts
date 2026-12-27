// One sign-in from an MCP client lasts a fixed time, refreshes included: then the person signs in at the
// company IdP again, so a role taken away there, or a removed account, cannot live on through refreshes.
import { describe, expect, it } from 'vitest';
import { buildBroker } from './broker';
import { newBrokerKey } from './keys';
import { createMemoryBrokerStore } from './store';

describe('sign-in lifetime', () => {
  it('refreshing never extends a sign-in past its end', async () => {
    let t = Date.UTC(2026, 11, 27, 9);
    const clock = () => t;
    const store = createMemoryBrokerStore(clock);
    const broker = await buildBroker({
      issuer: 'https://auth.acme.example', resources: ['https://mcp.acme.example/mcp'], key: await newBrokerKey(), clock, store,
      upstream: { issuer: 'https://login.acme.example', clientId: 'cordon-broker', clientSecret: 'upstream-secret' },
      exchange: [{ clientId: 'cordon-mcp', clientSecret: 'exchange-secret-for-tests-only-0123456789', audience: 'cordon' }],
      refreshTokenSeconds: 8 * 3600,
    });
    const reg = await broker.inject({ method: 'POST', url: '/register', payload: { client_name: 'Claude', redirect_uris: ['http://127.0.0.1:65530/callback'], token_endpoint_auth_method: 'none' } });
    const clientId = (reg.json<{ client_id: string }>()).client_id;
    // The person signed in at 09:00 (as the callback stores it): the sign-in ends at 17:00.
    await store.putRefresh(
      (await import('node:crypto')).createHash('sha256').update('first-refresh').digest('base64url'),
      { clientId, user: { sub: 'sam', tenantId: 'acme', roles: ['support'] }, resource: 'https://mcp.acme.example/mcp', family: 'f1', expiresAt: t + 8 * 3600_000, sessionEndsAt: t + 8 * 3600_000 },
    );
    const refresh = (rt: string) => broker.inject({ method: 'POST', url: '/token', payload: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt, client_id: clientId }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });

    // Refreshed every few hours, the sign-in still ends at 17:00.
    t += 4 * 3600_000; // 13:00
    const r1 = await refresh('first-refresh');
    expect(r1.statusCode).toBe(200);
    t += 3.9 * 3600_000; // 16:54
    const r2 = await refresh(r1.json<{ refresh_token: string }>().refresh_token);
    expect(r2.statusCode).toBe(200);
    // The last access token stops at 17:00, not ten minutes later.
    expect(r2.json<{ expires_in: number }>().expires_in).toBe(360);
    t += 10 * 60_000; // 17:04
    const r3 = await refresh(r2.json<{ refresh_token: string }>().refresh_token);
    expect(r3.statusCode).toBe(400);
    await broker.close();
  });
});
