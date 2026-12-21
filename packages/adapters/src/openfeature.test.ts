import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FlagdProvider } from '@openfeature/flagd-provider';
import { afterAll, describe, expect, it } from 'vitest';
import { OpenFeature } from '@openfeature/server-sdk';
import { createOpenFeatureFlags, flagdDocument } from './openfeature';

describe('OpenFeature flags adapter (flagd, in-process, file source)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'facet-flags-'));
  const file = join(dir, 'flags.json');
  afterAll(async () => {
    await OpenFeature.close();
  });

  it('evaluates per tenant and picks up a flipped flag from the file', async () => {
    writeFileSync(file, JSON.stringify(flagdDocument({ northwind: { refunds_v2: true }, globex: { refunds_v2: false } })));
    const flags = await createOpenFeatureFlags(new FlagdProvider({ resolverType: 'in-process', offlineFlagSourcePath: file }), 'test-flagd');
    expect(await flags.evaluate({ tenantId: 'northwind', userId: 'sam@northwind' }, ['refunds_v2', 'unknown'])).toEqual({ refunds_v2: true, unknown: false });
    expect(await flags.evaluate({ tenantId: 'globex', userId: 'kai@globex' }, ['refunds_v2'])).toEqual({ refunds_v2: false });

    // flagd's file watcher (fs.watchFile) takes its baseline asynchronously; a write before that is never seen.
    await new Promise((r) => setTimeout(r, 1500));
    writeFileSync(file, JSON.stringify(flagdDocument({ northwind: { refunds_v2: false }, globex: { refunds_v2: false } })));
    const started = Date.now();
    let value = true;
    while (value && Date.now() - started < 20_000) {
      await new Promise((r) => setTimeout(r, 100));
      value = (await flags.evaluate({ tenantId: 'northwind', userId: 'sam@northwind' }, ['refunds_v2'])).refunds_v2 ?? true;
    }
    expect(value).toBe(false);
    console.log(`flagd picked up the change in ${String(Date.now() - started)} ms`);
  }, 30_000);
});
