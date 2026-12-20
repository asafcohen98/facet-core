import { configFromEnv } from './config';
import { buildServer } from './server';

const port = Number(process.env.MCP_SERVER_PORT ?? 4100);
const host = process.env.HOST ?? '127.0.0.1';

const cfg = configFromEnv();
const app = buildServer({ logger: { level: process.env.LOG_LEVEL ?? 'info' } }, cfg);
app.log.info({ tools: cfg.deps.catalog.tools.map((t) => t.name), excluded: cfg.excluded }, 'element tools loaded');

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
