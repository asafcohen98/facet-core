// pnpm manifest:check [manifest.yaml] [openapi.yaml]: the contract check for CI. Exits 1 on any error.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { checkManifest, loadManifest, ManifestError } from './index';

const [manifestPath = 'config/manifest.billing.yaml', openapiPath = 'apps/billing-api/openapi.yaml'] = process.argv.slice(2);
try {
  const findings = checkManifest(loadManifest(readFileSync(manifestPath, 'utf8')), parse(readFileSync(openapiPath, 'utf8'), { maxAliasCount: 0 }));
  for (const f of findings) process.stdout.write(`${f.level.padEnd(7)} ${f.path}: ${f.message}\n`);
  const errors = findings.filter((f) => f.level === 'error').length;
  process.stdout.write(errors === 0 ? `ok: ${manifestPath} matches ${openapiPath}\n` : `${String(errors)} error(s)\n`);
  process.exitCode = errors === 0 ? 0 : 1;
} catch (e) {
  process.stderr.write(e instanceof ManifestError ? `invalid manifest:\n${e.message}\n` : `${String(e)}\n`);
  process.exitCode = 1;
}
