import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIT_PROFILES, MAX_APP_BYTES, checkPageFile, fitReport, judgeFit, withHostCsp, type FitMeasure } from './fit-check';

const ok: FitMeasure = { width: 720, scrollWidth: 720, height: 300, text: 200, scrollers: [], sticking: [], fixed: [], targets: [{ el: 'button', w: 80, h: 36 }], panel: null, pageBackground: null };
const [desktop, dark, phone] = FIT_PROFILES as [typeof FIT_PROFILES[0], typeof FIT_PROFILES[0], typeof FIT_PROFILES[0]];

describe('fit check', () => {
  it('passes a page that fits', () => {
    expect(judgeFit(desktop, 'Desktop, shown', ok, { toolCalls: ['facet_payload'], blocked: [], errors: [] })).toEqual([]);
    expect(checkPageFile('<html><head><meta name="viewport" content="width=device-width"></head><body><script>1</script></body></html>')).toEqual([]);
  });

  it('fails what breaks inside an agent', () => {
    const f = judgeFit(phone, 'Phone, shown', { ...ok, width: 360, scrollWidth: 520, text: 0, sticking: [{ el: 'table.wide', right: 520 }], targets: [{ el: 'button', w: 60, h: 24 }] }, { toolCalls: [], blocked: ['Refused to connect'], errors: [] });
    expect(f.filter((x) => x.level === 'fail').map((x) => x.message.split(' ').slice(0, 4).join(' '))).toEqual([
      'It never asked Cordon', 'Nothing readable showed.', 'The page is 160', 'It tried to reach',
    ]);
    expect(f.find((x) => x.level === 'warn')?.message).toMatch(/smaller than 32 px/);
  });

  it('fails a page that calls Cordon without the open view\'s key', () => {
    const f = judgeFit(desktop, 'Desktop, shown', ok, { toolCalls: ['facet_payload', 'facet_act'], withoutView: ['facet_act', 'facet_act'], blocked: [], errors: [] });
    expect(f.map((x) => x.level)).toEqual(['fail']);
    expect(f[0]?.message).toMatch(/^facet_act went without the open view's key, so Cordon will refuse it/);
  });

  it('warns about sideways scrolling, fixed dialogs, height and bright panels in dark mode', () => {
    const f = judgeFit(dark, 'Desktop, dark', { ...ok, height: 900, scrollers: [{ el: 'div.overflow-x-auto', hidden: 240 }], fixed: ['div[role=dialog]'], panel: { el: 'div.bg-white', luminance: 1, coverage: 0.9 }, pageBackground: 1 });
    expect(f.map((x) => x.level)).toEqual(['warn', 'warn', 'warn', 'warn', 'warn']);
    expect(fitReport('invoices.html', f, [])).toMatch(/^# invoices.html: It fits, with 5 thing/);
  });

  it('reads the page file: size, network files and the viewport tag', () => {
    const page = `<html><head><link rel="stylesheet" href="https://cdn.example/x.css"><style>@font-face{src:url(https://fonts.example/a.woff2)}</style></head><body>${'x'.repeat(MAX_APP_BYTES)}</body></html>`;
    expect(checkPageFile(page).map((x) => x.level)).toEqual(['fail', 'fail', 'fail', 'warn']);
    expect(withHostCsp('<html><head><title>a</title>')).toMatch(/^<html><head><meta http-equiv="Content-Security-Policy"/);
  });

  const genericApp = new URL('../dist/app.html', import.meta.url);
  it.skipIf(!existsSync(genericApp))('finds nothing wrong in the files of Cordon\'s own widget app', () => {
    const generic = readFileSync(genericApp, 'utf8');
    expect(checkPageFile(generic).filter((x) => x.level === 'fail')).toEqual([]);
  });
});
