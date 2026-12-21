import { describe, expect, it, vi } from 'vitest';
import { companyAppHtml, parseCompanyApps } from './company-apps';

const html = (body: string, type = 'text/html; charset=utf-8', status = 200) => new Response(body, { status, headers: { 'content-type': type } });

describe('parseCompanyApps', () => {
  it('reads widget=url pairs and refuses unknown widgets, plain http and credentials', () => {
    const apps = parseCompanyApps('invoices=https://acme.example/cordon/invoices.html, credits=http://localhost:5174/c.html', ['invoices', 'credits']);
    expect(apps.get('invoices')?.href).toBe('https://acme.example/cordon/invoices.html');
    expect(apps.get('credits')?.host).toBe('localhost:5174');
    expect(parseCompanyApps(undefined, ['invoices']).size).toBe(0);
    expect(() => parseCompanyApps('nope=https://a.example/x.html', ['invoices'])).toThrow(/not a widget/);
    expect(() => parseCompanyApps('invoices=http://acme.example/x.html', ['invoices'])).toThrow(/https/);
    expect(() => parseCompanyApps('invoices=https://u:p@acme.example/x.html', ['invoices'])).toThrow(/credentials/);
  });
});

describe('companyAppHtml', () => {
  const apps = parseCompanyApps('invoices=https://acme.example/cordon/invoices.html', ['invoices', 'credits']);
  const fallback = (w: string) => `generic:${w}`;

  it('serves the company page for its widget, caches it, and the generic app for the rest', async () => {
    let t = 0;
    const fetchMock = vi.fn(async () => html('<html>acme</html>'));
    const page = companyAppHtml(apps, fallback, { fetch: fetchMock as unknown as typeof fetch, now: () => t, cacheMs: 1000 });
    expect(await page('invoices')).toBe('<html>acme</html>');
    expect(await page('invoices')).toBe('<html>acme</html>');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    t = 2000;
    await page('invoices');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await page('credits')).toBe('generic:credits');
  });

  it('falls back to the generic app, or the last good copy, when the page cannot be used', async () => {
    const warn = vi.fn();
    let t = 0;
    const answers = [html('<html>acme</html>'), html('{}', 'application/json'), html('nope', 'text/html', 500)];
    const page = companyAppHtml(apps, fallback, { fetch: (async () => answers.shift()!) as unknown as typeof fetch, now: () => t, cacheMs: 10, warn });
    expect(await page('invoices')).toBe('<html>acme</html>');
    t = 100;
    expect(await page('invoices')).toBe('<html>acme</html>');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/not text\/html.*last copy/));
    const fresh = companyAppHtml(apps, fallback, { fetch: (async () => html('x'.repeat(50))) as unknown as typeof fetch, maxBytes: 10, warn });
    expect(await fresh('invoices')).toBe('generic:invoices');
  });
});
