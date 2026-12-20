import { LocalFileKms } from './core/kms';
import { signingKeysFromFile } from './core/keys';
import { MemoryRateLimiter } from './core/ratelimit';
import { loadConfig } from './config';
import { seedDemo } from './seed';
import { buildServer } from './server';
import { MemorySessionState, MemoryStore } from './stores/memory';
import { enableAppRole, migrate } from './stores/migrate';
import { PostgresStore, watchPool } from './stores/postgres';
import { RedisRateLimiter, RedisSessionState, connectRedis } from './stores/redis';
import type { GatewayStore, SessionState } from './stores/types';
import type { RateLimiter } from './core/ratelimit';
import { loadUpstreams } from './upstreams';
import { join } from 'node:path';
import pg from 'pg';

const config = loadConfig();
const kms = LocalFileKms.fromFile(config.kmsKeyFile, { create: config.createKeys });
const keys = await signingKeysFromFile(config.signingKeyBase, { create: config.createKeys });

let store: GatewayStore;
let sessions: SessionState;
let rateLimiter: RateLimiter;
if (config.store === 'memory') {
  store = new MemoryStore();
  sessions = new MemorySessionState();
  rateLimiter = new MemoryRateLimiter();
} else {
  if (config.databaseAdminUrl !== undefined) {
    const admin = watchPool(new pg.Pool({ connectionString: config.databaseAdminUrl, max: 1 }));
    try {
      await migrate(admin, join(config.repoRoot, 'db', 'migrations'));
      if (config.appRolePassword !== undefined) await enableAppRole(admin, config.appRolePassword);
    } finally {
      await admin.end();
    }
  }
  store = PostgresStore.connect(config.databaseUrl ?? '', config.demoSeed ? config.databaseAdminUrl : undefined);
  const redis = await connectRedis(config.redisUrl ?? '');
  sessions = new RedisSessionState(redis);
  rateLimiter = new RedisRateLimiter(redis);
}
if (config.demoSeed) await seedDemo(store, kms);

const upstreams = loadUpstreams(config.repoRoot, config.upstreams, process.env, { config: config.configDir, specs: config.specRoot });
const app = buildServer(
  { store, sessions, rateLimiter, kms, keys, upstreams, allowedOrigins: config.allowedOrigins },
  {
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      // Tokens and keys must never reach logs.
      redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.body.token'], censor: '[redacted]' },
    },
  },
);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await store.close();
  await sessions.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: config.port, host: config.host });
  if (config.demoSeed) app.log.warn('demo seed loaded: public demo keys, local use only');
  for (const u of Object.values(upstreams)) {
    app.log.info({ upstream: u.config.id, manifests: Object.keys(u.policy.manifests) }, 'approved manifests loaded');
    for (const w of u.policy.warnings) app.log.warn({ upstream: u.config.id }, w);
  }
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
