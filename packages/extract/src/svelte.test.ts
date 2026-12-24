import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractWidget } from './build';
import { isSvelteRoot, paramsOf, svelteWidgetEntry, usesSvelteRouter } from './svelte';

const widget = { file: '/app/src/AlertsTable.svelte', exportName: 'default', route: '/teams/northwind/alerts', pattern: '/teams/:teamId/alerts' };
const main = `import { mount } from 'svelte';
import App from './App.svelte';
import { track } from './telemetry';
track('app_loaded');
mount(App, { target: document.getElementById('portal'), props: { accent: '#0f766e' } });`;

describe('svelteWidgetEntry', () => {
  it('with a router, mounts the app as it is and hands the widget and its params to the stand-in router', () => {
    expect(isSvelteRoot(main)).toBe(true);
    const e = svelteWidgetEntry('/app/src/main.ts', main, widget, 'virtual:cordon-runtime', true);
    expect(e.mountId).toBe('portal');
    expect(e.router).toBe('svelte-spa-router');
    expect(e.code.split('\n')[0]).toBe('import "virtual:cordon-runtime";');
    expect(e.code).toContain('import __CordonWidget from "/app/src/AlertsTable.svelte";');
    expect(e.code).toContain('params: {"teamId":"northwind"}');
    expect(e.code).toContain("mount(App, { target: document.getElementById('portal'), props: { accent: '#0f766e' } });");
    expect(e.code).toContain('import App from "/app/src/App.svelte";');
    expect(e.code).toContain("track('app_loaded');");
  });

  it('without a router, mounts the widget in place of App, by a named export too', () => {
    const e = svelteWidgetEntry('/app/src/main.ts', main, { ...widget, exportName: 'AlertsTable' }, 'r', false);
    expect(e.router).toBe('none');
    expect(e.code).toContain('import { AlertsTable as __CordonWidget } from "/app/src/AlertsTable.svelte";');
    expect(e.code).toContain('mount(__CordonWidget, {');
  });

  it('says what to do when the file does not mount a Svelte app', () => {
    expect(isSvelteRoot("import { createApp } from 'vue';")).toBe(false);
    expect(() => svelteWidgetEntry('/app/src/main.ts', "import { onMount } from 'svelte';", widget, 'r', true)).toThrow(/found no mount/);
  });

  it("reads a page's params from its pattern", () => {
    expect(paramsOf('/teams/:teamId/alerts', '/teams/north%20wind/alerts?x=1')).toEqual({ teamId: 'north wind' });
    expect(paramsOf('/settings', '/settings')).toEqual({});
  });
});

describe('extractWidget on a Svelte app', () => {
  it('builds Watchpost-Svelte into one page, with svelte-spa-router swapped', async () => {
    const app = fileURLToPath(new URL('../../../apps/watchpost-svelte', import.meta.url));
    expect(usesSvelteRouter(app)).toBe(true);
    const r = await extractWidget({ app, main: 'src/main.ts', widget: { ...widget, file: `${app}/src/AlertsTable.svelte` }, apiOrigins: ['https://api.watchpost.example'] });
    expect(r.framework).toBe('svelte');
    expect(r.router).toBe('svelte-spa-router');
    expect(r.html).toContain('<div id="app"></div>');
    expect(r.html).toContain('Alerts for');
    expect(r.html).toContain('data-cordon-widget');
    expect(r.html).not.toMatch(/<script[^>]+src=/);
  });
});
