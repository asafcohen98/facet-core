// Runs the pre-flight check against this container's settings and exits non-zero when Cordon cannot start.
import pg from 'pg';
import { formatPreflight, preflight } from './preflight';

const results = await preflight(process.env, {
  pingDatabase: async (url) => {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3000 });
    await client.connect();
    try {
      await client.query('SELECT 1');
    } finally {
      await client.end();
    }
  },
});
process.stdout.write(`${formatPreflight(results)}\n`);
process.exit(results.some((r) => r.status === 'fail') ? 1 : 0);
