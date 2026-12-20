// Gateway configuration from the environment. In production every setting is explicit; in
// development missing settings fall back to the local docker compose stack and a demo seed.
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export interface GatewayConfig {
  readonly production: boolean;
  readonly host: string;
  readonly port: number;
  readonly repoRoot: string;
  /** Manifests, policies, mappings: FACET_CONFIG_DIR, default <repo>/config. */
  readonly configDir: string;
  /** Root that the registry's spec paths (specs/<id>.json) are relative to: FACET_SPEC_ROOT, default the repo. */
  readonly specRoot: string;
  readonly store: 'postgres' | 'memory';
  /** Migrations and provisioning. */
  readonly databaseAdminUrl?: string;
  /** Request traffic, as facet_app (row-level security applies). */
  readonly databaseUrl?: string;
  readonly appRolePassword?: string;
  readonly redisUrl?: string;
  readonly kmsKeyFile: string;
  readonly signingKeyBase: string;
  readonly createKeys: boolean;
  readonly upstreams: readonly string[];
  readonly allowedOrigins: readonly string[];
  readonly demoSeed: boolean;
}

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const production = env.NODE_ENV === 'production';
  const need = (name: string, devDefault: string): string => {
    const v = env[name];
    if (v !== undefined && v !== '') return v;
    if (production) throw new Error(`${name} is required in production`);
    return devDefault;
  };
  const store = (env.FACET_STORE ?? 'postgres') as GatewayConfig['store'];
  if (store !== 'postgres' && store !== 'memory') throw new Error('FACET_STORE must be postgres or memory');
  if (store === 'memory' && production) throw new Error('FACET_STORE=memory is for development only');
  const stateDir = env.FACET_STATE_DIR ?? join(REPO_ROOT, '.facet');
  const appRolePassword = need('FACET_DB_APP_PASSWORD', 'facet_app_local_dev_only');
  const adminUrl = env.DATABASE_ADMIN_URL ?? (production ? undefined : 'postgres://facet:facet_local_dev@127.0.0.1:5432/facet');
  let databaseUrl = env.DATABASE_URL;
  if (databaseUrl === undefined && adminUrl !== undefined && !production) {
    const u = new URL(adminUrl);
    u.username = 'facet_app';
    u.password = appRolePassword;
    databaseUrl = u.toString();
  }
  if (store === 'postgres' && databaseUrl === undefined) throw new Error('DATABASE_URL is required');
  const origins = need('FACET_ALLOWED_ORIGINS', 'http://127.0.0.1:5173,http://127.0.0.1:5175,http://127.0.0.1:5176')
    .split(',').map((s) => s.trim()).filter(Boolean);
  for (const o of origins) if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o)) throw new Error(`not an origin: ${o}`);
  return {
    production,
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.GATEWAY_PORT ?? 4000),
    repoRoot: REPO_ROOT,
    configDir: env.FACET_CONFIG_DIR ?? join(REPO_ROOT, 'config'),
    specRoot: env.FACET_SPEC_ROOT ?? REPO_ROOT,
    store,
    ...(adminUrl === undefined ? {} : { databaseAdminUrl: adminUrl }),
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
    appRolePassword,
    redisUrl: need('REDIS_URL', 'redis://:facet_local_dev@127.0.0.1:6379'),
    kmsKeyFile: env.FACET_KMS_KEY_FILE ?? join(stateDir, 'kms-master.key'),
    signingKeyBase: env.FACET_SIGNING_KEY_FILE ?? join(stateDir, 'signing-key'),
    createKeys: !production,
    upstreams: (env.FACET_UPSTREAMS ?? 'halvard').split(',').map((s) => s.trim()).filter(Boolean),
    allowedOrigins: origins,
    demoSeed: env.FACET_DEMO_SEED === undefined ? !production : env.FACET_DEMO_SEED === '1',
  };
}
