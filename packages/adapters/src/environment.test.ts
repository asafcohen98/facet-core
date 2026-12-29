// A demo, a preview of a branch or a test run must not reach production's database or hold its secrets.
import { describe, expect, it } from 'vitest';
import { assertIsolated, deploymentEnvironment, isolationProblems, sharedWithProduction } from './environment';

// What a Vercel preview of the hosted demo held on Dec 29, by name (values made up here): the database
// integration's settings shared with Production.
const PREVIEW = {
  VERCEL_ENV: 'preview',
  DATABASE_URL: 'postgres://u:pw@ep-example-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require',
  DATABASE_URL_UNPOOLED: 'postgres://u:pw@ep-example.eu-central-1.aws.neon.tech/neondb',
  PGHOST: 'ep-example.eu-central-1.aws.neon.tech',
  PGPASSWORD: 'pw',
  POSTGRES_PASSWORD: 'pw',
  AWS_SECRET_ACCESS_KEY: 'x',
  NEON_PROJECT_ID: 'p',
  CORDON_SIGNING_PUBLIC_KEY_PEM: '-----BEGIN PUBLIC KEY-----',
};

describe('which environment a process runs in', () => {
  it('reads CORDON_ENVIRONMENT, then the platform, and calls an unset one production', () => {
    expect(deploymentEnvironment({})).toBe('production');
    expect(deploymentEnvironment({ VERCEL_ENV: 'preview' })).toBe('preview');
    expect(deploymentEnvironment({ VERCEL_ENV: 'production' })).toBe('production');
    expect(deploymentEnvironment({ CORDON_ENVIRONMENT: 'staging', VERCEL_ENV: 'production' })).toBe('staging');
    expect(() => deploymentEnvironment({ CORDON_ENVIRONMENT: 'prod' })).toThrow(/must be one of/);
  });

  it('a process running the self-contained demo is a demo, whatever the platform says', () => {
    expect(deploymentEnvironment({ VERCEL_ENV: 'production' }, { demo: true })).toBe('demo');
    expect(deploymentEnvironment({ CORDON_ENVIRONMENT: 'test' }, { demo: true })).toBe('test');
  });
});

describe('what a non-production environment may hold', () => {
  it('a preview with production\'s database and secrets is refused, by name only', () => {
    expect(isolationProblems(PREVIEW)).toEqual([
      { name: 'DATABASE_URL', why: 'remote-data' },
      { name: 'DATABASE_URL_UNPOOLED', why: 'remote-data' },
      { name: 'PGHOST', why: 'remote-data' },
      { name: 'PGPASSWORD', why: 'secret' },
      { name: 'POSTGRES_PASSWORD', why: 'secret' },
    ]);
    let message = '';
    try {
      assertIsolated(PREVIEW, { service: 'The proxy' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/^The proxy runs as preview and will not start/);
    expect(message).toContain('DATABASE_URL, DATABASE_URL_UNPOOLED, PGHOST');
    // Names only: never a value, an address or a password.
    expect(message).not.toMatch(/neon\.tech|pw@|postgres:\/\//);
  });

  it('production holds what it needs', () => {
    expect(isolationProblems({ ...PREVIEW, VERCEL_ENV: 'production' })).toEqual([]);
    expect(() => assertIsolated({ DATABASE_URL: PREVIEW.DATABASE_URL, CORDON_SIGNING_PRIVATE_KEY_PEM: 'k' })).not.toThrow();
  });

  it('a database on this machine or beside it in compose is the environment\'s own; a secret of Cordon\'s is not', () => {
    expect(isolationProblems({ CORDON_ENVIRONMENT: 'test', POSTGRES_URL: 'postgres://postgres:cordon-ci@127.0.0.1:5432/postgres', REDIS_URL: 'redis://redis:6379', DATABASE_URL: 'postgres://cordon@postgres:5432/cordon' })).toEqual([]);
    expect(isolationProblems({ CORDON_ENVIRONMENT: 'test', CORDON_BACKEND_CLIENT_SECRET: 's', FACET_CHANGES_HOOK_SECRET: 'h', CORDON_POLICY_WEBHOOK_SECRET: 'w' }).map((p) => p.name))
      .toEqual(['CORDON_BACKEND_CLIENT_SECRET', 'CORDON_POLICY_WEBHOOK_SECRET', 'FACET_CHANGES_HOOK_SECRET']);
  });

  it('the local demo\'s own made-up key and a developer\'s own tokens are not production\'s', () => {
    expect(isolationProblems({ BILLING_SERVICE_KEY: 'billing_service_key_local_only', GH_TOKEN: 'x', NPM_TOKEN: 'y', AWS_SECRET_ACCESS_KEY: 'z' }, { demo: true })).toEqual([]);
  });

  it('a database address that names no host is refused: it cannot be told apart from production\'s', () => {
    expect(isolationProblems({ CORDON_ENVIRONMENT: 'demo', DATABASE_URL: 'not a url' })).toEqual([{ name: 'DATABASE_URL', why: 'remote-data' }]);
  });

  it('an environment whose database and secrets are its own says so, and starts', () => {
    expect(isolationProblems({ ...PREVIEW, CORDON_ENVIRONMENT_ISOLATED: '1' })).toEqual([]);
  });
});

describe('a hosting project\'s settings', () => {
  it('names the secrets and database settings shared between Production and Preview or Development', () => {
    expect(sharedWithProduction([
      { key: 'DATABASE_URL', target: ['preview', 'production'], type: 'sensitive' },
      { key: 'AWS_SECRET_ACCESS_KEY', target: ['production'], type: 'sensitive' },
      { key: 'AWS_SECRET_ACCESS_KEY', target: ['preview'], type: 'sensitive' },
      { key: 'CORDON_SIGNING_PRIVATE_KEY_PEM', target: ['production'], type: 'sensitive' },
      { key: 'CORDON_PUBLIC_URL', target: ['production', 'preview'], type: 'plain' },
      { key: 'CORDON_FLAGS_HTTP_TOKEN', target: ['production', 'development'], type: 'encrypted' },
    ])).toEqual(['CORDON_FLAGS_HTTP_TOKEN', 'DATABASE_URL']);
  });
});
