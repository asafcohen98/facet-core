// Seeds the local DefectDojo with fictional Acme Bank findings. Idempotent.
//   pnpm --filter @facet-app/real-targets seed:defectdojo
// Uses DefectDojo's own import API with its "Generic Findings Import" format, so the data goes
// through the same path a real scanner upload would.
import { dojoImports, genericImportFile } from '../src/seed-data';
import { DOJO_URL, dojoLogin, http, json } from '../src/local';

interface Page<T> {
  count: number;
  results: T[];
}

const dojo = await dojoLogin();

for (const imp of dojoImports()) {
  const products = json<Page<{ id: number }>>(
    await dojo.call('GET', `/api/v2/products/?name=${encodeURIComponent(imp.product)}`),
    'find product',
  );
  const product = products.results[0];
  if (product !== undefined) {
    const findings = json<Page<unknown>>(
      await dojo.call('GET', `/api/v2/findings/?product_name=${encodeURIComponent(imp.product)}&limit=1`),
      'count findings',
    );
    if (findings.count > 0) {
      console.log(`${imp.product}: already seeded (${String(findings.count)} findings)`);
      continue;
    }
  }

  const form = new FormData();
  form.set('scan_type', 'Generic Findings Import');
  form.set('file', new Blob([genericImportFile(imp.findings)], { type: 'application/json' }), 'acme-findings.json');
  form.set('product_type_name', imp.productType);
  form.set('product_name', imp.product);
  form.set('engagement_name', imp.engagement);
  form.set('test_title', imp.testTitle);
  form.set('auto_create_context', 'true');
  form.set('minimum_severity', 'Info');
  form.set('active', 'true');
  form.set('close_old_findings', 'false');
  // Serialise the multipart body with the platform encoder, then send it with the shared client.
  const encoded = new Request(DOJO_URL, { method: 'POST', body: form });
  const res = await http({
    url: `${DOJO_URL}/api/v2/import-scan/`,
    method: 'POST',
    headers: {
      authorization: `Token ${dojo.token}`,
      'content-type': encoded.headers.get('content-type') ?? '',
    },
    body: Buffer.from(await encoded.arrayBuffer()),
  });
  const out = json<{ statistics?: { after?: { total?: number } } }>(res, `import ${imp.product}`);
  console.log(`${imp.product}: imported ${String(imp.findings.length)} findings (now ${String(out.statistics?.after?.total ?? '?')})`);
}

const all = json<Page<unknown>>(await dojo.call('GET', '/api/v2/findings/?limit=1'), 'count all findings');
console.log(`DefectDojo seeded: ${String(all.count)} findings`);
