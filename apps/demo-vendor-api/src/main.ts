import { parseApiKeys } from './auth';
import { parseRelease } from './release';
import { buildServer } from './server';

const port = Number(process.env.DEMO_VENDOR_API_PORT ?? 4200);
const host = process.env.HOST ?? '127.0.0.1';
const rawKeys = process.env.HALVARD_API_KEYS;

const release = parseRelease(process.env.HALVARD_RELEASE);
const app = buildServer({
  release,
  ...(rawKeys ? { apiKeys: parseApiKeys(rawKeys) } : {}),
  fastify: {
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      // API keys must never reach logs.
      redact: { paths: ['req.headers.authorization', 'req.headers.cookie'], censor: '[redacted]' },
    },
  },
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port, host });
  if (release !== 'current') app.log.warn({ release }, 'serving a scripted next release of the Halvard API');
  if (!rawKeys) app.log.warn('HALVARD_API_KEYS not set: using public demo keys (local use only)');
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
