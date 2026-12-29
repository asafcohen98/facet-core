// Runs Cordon's OAuth broker. Settings (see docs/mcp-sign-in.md):
//   CORDON_BROKER_ISSUER          its public URL (https in production)
//   CORDON_BROKER_RESOURCES       the MCP server URL(s) tokens are for, comma-separated
//   CORDON_BROKER_UPSTREAM_ISSUER, _CLIENT_ID, _CLIENT_SECRET, _SCOPE: Cordon's confidential client at the company IdP
//   CORDON_BROKER_TENANT_CLAIM, _ROLES_CLAIM, _EMAIL_CLAIM, _NAME_CLAIM, _FIXED_TENANT: how to read the IdP's ID token
//   CORDON_BROKER_EXCHANGE_CLIENT_ID, _SECRET, _AUDIENCE: the MCP server's client for token exchange, and the proxy's audience
//   CORDON_BROKER_SIGNING_KEY     path (without .pem) of its Ed25519 key; created when unset
//   CORDON_BROKER_SIGNING_PRIVATE_KEY_PEM, _PUBLIC_KEY_PEM  the same key as PEM text (hosts without a disk)
//   CORDON_BROKER_REDIRECT_HOSTS  optional allowlist of client redirect hosts (e.g. claude.ai,chatgpt.com)
//   CORDON_BROKER_STORE           memory (one instance) or postgres (DATABASE_URL; any number of instances)
//   CORDON_BROKER_HOST, CORDON_BROKER_PORT (default 127.0.0.1:4400)
import pg from 'pg';
import { assertIsolated } from '@facet/adapters';
import { buildBroker } from './broker';
import { brokerKeyFromFile, brokerKeyFromPem } from './keys';
import { createPostgresBrokerStore } from './store-postgres';

const env = process.env;
// A preview, test or demo broker never runs with production's database or secrets (see @facet/adapters environment).
assertIsolated(env, { service: 'The OAuth broker' });
const need = (k: string): string => {
  const v = env[k]?.trim();
  if (v === undefined || v === '') throw new Error(`${k} is required`);
  return v;
};
const opt = (k: string) => (env[k]?.trim() === '' ? undefined : env[k]?.trim());
const list = (k: string) => (opt(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const optional = <K extends string>(k: string, key: K): { [P in K]?: string } => {
  const v = opt(k);
  return (v === undefined ? {} : { [key]: v }) as { [P in K]?: string };
};

const hours = (v: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 24 * 30) throw new Error('CORDON_BROKER_SESSION_HOURS must be a number of hours, more than 0 and at most 720');
  return Math.round(n * 3600);
};

const storeKind = opt('CORDON_BROKER_STORE') ?? 'memory';
if (storeKind !== 'memory' && storeKind !== 'postgres') throw new Error('CORDON_BROKER_STORE must be memory or postgres');
const store = storeKind === 'postgres' ? await createPostgresBrokerStore(new pg.Pool({ connectionString: opt('DATABASE_URL_UNPOOLED') ?? need('DATABASE_URL'), max: 5 })) : undefined;

const app = await buildBroker({
  ...(store === undefined ? {} : { store }),
  issuer: need('CORDON_BROKER_ISSUER'),
  resources: list('CORDON_BROKER_RESOURCES'),
  upstream: {
    issuer: need('CORDON_BROKER_UPSTREAM_ISSUER'),
    clientId: need('CORDON_BROKER_UPSTREAM_CLIENT_ID'),
    clientSecret: need('CORDON_BROKER_UPSTREAM_CLIENT_SECRET'),
    ...optional('CORDON_BROKER_UPSTREAM_SCOPE', 'scope'),
    ...optional('CORDON_BROKER_TENANT_CLAIM', 'tenantClaim'),
    ...optional('CORDON_BROKER_ROLES_CLAIM', 'rolesClaim'),
    ...optional('CORDON_BROKER_EMAIL_CLAIM', 'emailClaim'),
    ...optional('CORDON_BROKER_NAME_CLAIM', 'nameClaim'),
    ...optional('CORDON_BROKER_FIXED_TENANT', 'fixedTenant'),
  },
  exchange: [{ clientId: need('CORDON_BROKER_EXCHANGE_CLIENT_ID'), clientSecret: need('CORDON_BROKER_EXCHANGE_SECRET'), audience: need('CORDON_BROKER_EXCHANGE_AUDIENCE') }],
  key: opt('CORDON_BROKER_SIGNING_PRIVATE_KEY_PEM') !== undefined
    ? await brokerKeyFromPem(need('CORDON_BROKER_SIGNING_PRIVATE_KEY_PEM'), need('CORDON_BROKER_SIGNING_PUBLIC_KEY_PEM'))
    : await brokerKeyFromFile(opt('CORDON_BROKER_SIGNING_KEY') ?? '.facet/broker-signing', { create: opt('CORDON_BROKER_SIGNING_KEY') === undefined }),
  redirectHosts: list('CORDON_BROKER_REDIRECT_HOSTS'),
  // CORDON_BROKER_SESSION_HOURS: how long one sign-in from an MCP client lasts before the company IdP is asked again (default 8).
  ...(opt('CORDON_BROKER_SESSION_HOURS') === undefined ? {} : { refreshTokenSeconds: hours(opt('CORDON_BROKER_SESSION_HOURS') ?? '') }),
  logger: true,
});
if (list('CORDON_BROKER_RESOURCES').length === 0) throw new Error('CORDON_BROKER_RESOURCES is required');
if (need('CORDON_BROKER_EXCHANGE_SECRET').length < 32) throw new Error('CORDON_BROKER_EXCHANGE_SECRET must be at least 32 characters');
await app.listen({ host: opt('CORDON_BROKER_HOST') ?? '127.0.0.1', port: Number(opt('CORDON_BROKER_PORT') ?? opt('PORT') ?? 4400) });
