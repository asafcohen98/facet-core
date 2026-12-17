import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLimiter, upstreams, type UpstreamConfig } from './registry';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const all: UpstreamConfig[] = Object.values(upstreams);

describe('upstream registry', () => {
  it('keys entries by their id', () => {
    for (const [key, cfg] of Object.entries(upstreams)) expect(cfg.id).toBe(key);
  });

  it('points every entry at a spec stored in the repo', () => {
    for (const cfg of all) expect(existsSync(join(ROOT, cfg.spec)), cfg.spec).toBe(true);
  });

  it('records a positive limit with its source for every upstream', () => {
    for (const cfg of all) {
      expect(cfg.rateLimit.limit).toBeGreaterThan(0);
      expect(cfg.rateLimit.windowMs).toBeGreaterThan(0);
      expect(cfg.rateLimit.source.length).toBeGreaterThan(10);
    }
  });

  it('names env vars for secrets and never holds a secret value', () => {
    for (const cfg of all) {
      const text = JSON.stringify(cfg.auth);
      expect(text).not.toMatch(/hv_demo_|password"\s*:\s*"[^"]*[^A-Z_"]/);
      for (const [k, v] of Object.entries(cfg.auth)) {
        if (k.endsWith('Env')) expect(v).toMatch(/^[A-Z][A-Z0-9_]+$/);
      }
    }
  });

  it('pins a CA instead of disabling TLS for HTTPS upstreams', () => {
    for (const cfg of all.filter((c) => c.defaultBaseUrl.startsWith('https:'))) {
      expect(cfg.caFileEnv).toBeDefined();
    }
  });

  it('models the facts found for the real upstreams', () => {
    expect(upstreams.wazuh.rateLimit).toMatchObject({ limit: 300, scope: 'per-client-ip', basis: 'published' });
    expect(upstreams.wazuh.auth.type).toBe('jwt-login');
    expect(upstreams.defectdojo.rateLimit).toMatchObject({ basis: 'measured', maxConcurrent: 4 });
    expect(upstreams.defectdojo.auth.type).toBe('token');
  });

  it('creates a limiter below the upstream limit', () => {
    const limiter = createLimiter(upstreams.wazuh);
    expect(limiter.effectiveLimit).toBeLessThan(300);
    limiter.close();
  });
});
