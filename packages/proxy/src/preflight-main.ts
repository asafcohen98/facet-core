// Runs the pre-flight check against this container's settings and exits non-zero when Cordon cannot start.
import pg from 'pg';
import { formatPreflight, preflight } from './preflight';
import { applyStackFile } from './stack';

// The stack file (CORDON_STACK) fills in the settings first, exactly as the proxy does when it starts.
try {
  const path = applyStackFile(process.env);
  if (path !== undefined) process.stdout.write(`Setup read from ${path}.\n`);
} catch (e) {
  process.stdout.write(`FAIL  Stack file: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}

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
