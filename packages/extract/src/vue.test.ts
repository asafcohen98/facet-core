import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractWidget } from './build';
import { isVueRoot, vueRouterShim, vueWidgetEntry } from './vue';

const widget = { file: '/app/src/AlertsTable.vue', exportName: 'default', route: '/teams/northwind/alerts', pattern: '/teams/:teamId/alerts' };

describe('vueWidgetEntry', () => {
  it('keeps the plugins and start-up code, and gives the root component way to the widget', () => {
    const main = `import { VueQueryPlugin } from '@tanstack/vue-query';
import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from './App.vue';
import { router } from './router';
import { track } from './telemetry';
track('app_loaded');
createApp(App, { title: 'Watchpost' }).use(createPinia()).use(VueQueryPlugin).use(router).mount('#portal');`;
    expect(isVueRoot(main)).toBe(true);
    const e = vueWidgetEntry('/app/src/main.ts', main, widget, 'virtual:cordon-runtime');
    expect(e.mountId).toBe('portal');
    expect(e.code.split('\n')[0]).toBe('import "virtual:cordon-runtime";');
    expect(e.code).toContain('import __CordonWidget from "/app/src/AlertsTable.vue";');
    expect(e.code).toContain("createApp(__CordonRoot, { title: 'Watchpost' }).use(createPinia()).use(VueQueryPlugin).use(router).mount('#portal');");
    expect(e.code).toContain('from "/app/src/router"');
    expect(e.code).toContain("track('app_loaded');");
  });

  it('takes a named export and a createApp imported under another name', () => {
    const main = `import { createApp as make } from 'vue';
import Root from './Root.vue';
const app = make(Root);
app.mount('#app');`;
    const e = vueWidgetEntry('/app/src/main.ts', main, { ...widget, exportName: 'AlertsTable' }, 'r');
    expect(e.code).toContain('import { AlertsTable as __CordonWidget } from "/app/src/AlertsTable.vue";');
    expect(e.code).toContain('const app = make(__CordonRoot);');
  });

  it('says what to do when the file does not mount a Vue app', () => {
    expect(isVueRoot("import { createRoot } from 'react-dom/client';")).toBe(false);
    expect(() => vueWidgetEntry('/app/src/main.ts', "import { ref } from 'vue';", widget, 'r')).toThrow(/found no createApp/);
  });
});

describe('vueRouterShim', () => {
  it("makes the app's router open at the widget's page, with the widget as its one route", () => {
    const shim = vueRouterShim(widget);
    expect(shim).toContain("export * from 'vue-router';");
    expect(shim).toContain('export function createRouter(options)');
    expect(shim).toContain('history.replace("/teams/northwind/alerts");');
    expect(shim).toContain('path: "/teams/:teamId/alerts"');
    expect(shim).toContain('routes: [route]');
    expect(shim).toContain('export function createWebHistory(base) { return __cordonMemory(base); }');
  });
});

describe('extractWidget on a Vue app', () => {
  it('builds Watchpost-Vue into one page, with vue-router swapped', async () => {
    const app = fileURLToPath(new URL('../../../apps/watchpost-vue', import.meta.url));
    const r = await extractWidget({ app, main: 'src/main.ts', widget: { ...widget, file: `${app}/src/AlertsTable.vue` }, apiOrigins: ['https://api.watchpost.example'] });
    expect(r.framework).toBe('vue');
    expect(r.router).toBe('vue-router');
    expect(r.html).toContain('<div id="app"></div>');
    expect(r.html).toContain('Alerts for');
    expect(r.html).not.toMatch(/<script[^>]+src=/);
  });
});
