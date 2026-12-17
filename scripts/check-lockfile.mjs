#!/usr/bin/env node
// Lockfile policy (supply chain). Fails CI when the lockfile:
//  - pulls any package from somewhere other than the npm registry (tarball URLs, git, GitHub codeload);
//  - is missing, or the workspace drops the release-age and build-script guards.
// `pnpm install --frozen-lockfile` separately proves the lockfile matches every package.json.
import { readFileSync, existsSync } from 'node:fs';

const errors = [];
if (!existsSync('pnpm-lock.yaml')) errors.push('pnpm-lock.yaml is missing');
else {
  const lock = readFileSync('pnpm-lock.yaml', 'utf8');
  const banned = [
    [/tarball:\s*\S+/g, 'direct tarball dependency'],
    [/codeload\.github\.com/g, 'GitHub codeload dependency'],
    [/\bgit\+(ssh|https?):/g, 'git dependency'],
    [/resolution:\s*\{[^}]*\brepo:/g, 'git repo resolution'],
  ];
  for (const [re, what] of banned) {
    const m = lock.match(re);
    if (m) errors.push(`${what}: ${m.slice(0, 3).join(', ')}`);
  }
}
const ws = readFileSync('pnpm-workspace.yaml', 'utf8');
if (!/^minimumReleaseAge:\s*\d+/m.test(ws)) errors.push('pnpm-workspace.yaml must set minimumReleaseAge');
if (!/^onlyBuiltDependencies:/m.test(ws)) errors.push('pnpm-workspace.yaml must allowlist onlyBuiltDependencies');

if (errors.length) {
  console.error('Lockfile policy failed:\n - ' + errors.join('\n - '));
  process.exit(1);
}
console.log('Lockfile policy OK');
