import { buildServer } from './server';

const port = Number(process.env.DEMO_VENDOR_API_PORT ?? 4200);
const host = process.env.HOST ?? '127.0.0.1';

const app = buildServer({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
