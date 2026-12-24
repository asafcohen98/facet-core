import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { angularRouterShim, angularWidgetEntry, isAngularRoot } from './angular';
import { extractWidget } from './build';

const widget = { file: '/app/src/app/alerts-table.ts', exportName: 'AlertsTable', route: '/teams/northwind/alerts', pattern: '/teams/:teamId/alerts' };
const main = `import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig } from './app/app.config';
import { track } from './telemetry';
track('app_loaded');
bootstrapApplication(App, appConfig).catch((err) => console.error(err));`;
const appDir = fileURLToPath(new URL('../../../apps/watchpost-angular', import.meta.url));

describe('angularWidgetEntry', () => {
  it('bootstraps the app as it is, with Cordon first and the widget hidden from nothing but itself', () => {
    expect(isAngularRoot(main)).toBe(true);
    const e = angularWidgetEntry('/app/src/main.ts', main, widget, 'virtual:cordon-runtime', 'app-root');
    expect(e.code.split('\n')[0]).toBe('import "virtual:cordon-runtime";');
    expect(e.mountTag).toBe('app-root');
    expect(e.code).toContain('import { AlertsTable as __CordonWidget } from "/app/src/app/alerts-table.ts";');
    expect(e.code).toContain('import { appConfig } from "/app/src/app/app.config";');
    expect(e.code).toContain('bootstrapApplication(App, appConfig)');
    expect(e.code).toContain("track('app_loaded');");
    expect(e.code).toContain("__cordonReflect(__CordonWidget)?.selector || 'ng-component'");
  });

  it('says what to do when the file does not start an Angular app', () => {
    expect(isAngularRoot("import { mount } from 'svelte';")).toBe(false);
    expect(() => angularWidgetEntry('/app/src/main.ts', "import { Component } from '@angular/core';", widget, 'r', 'app-root')).toThrow(/found no bootstrapApplication/);
  });
});

describe('angularRouterShim', () => {
  it("gives the app's router one route, the widget, and a location in memory", () => {
    const shim = angularRouterShim(widget);
    expect(shim).toContain("export * from '@angular/router';");
    expect(shim).toContain('{ path: "teams/:teamId/alerts", component: __CordonWidget }');
    expect(shim).toContain("{ path: '**', redirectTo: \"/teams/northwind/alerts\" }");
    expect(shim).toContain('export function provideRouter(routes, ...features)');
    expect(shim).toContain('__cordonReal.RouterModule.forRoot = function');
    expect(shim).toContain('provideLocationMocks');
  });
});

describe('extractWidget on an Angular app', () => {
  const spec = { ...widget, file: `${appDir}/src/app/alerts-table.ts` };

  it('builds Watchpost-Angular (its Vite config) into one page, with the router swapped', async () => {
    const r = await extractWidget({ app: appDir, main: 'src/main.ts', widget: spec, apiOrigins: ['https://api.watchpost.example'] });
    expect(r.framework).toBe('angular');
    expect(r.router).toBe('@angular/router');
    expect(r.html).toContain('<app-root></app-root>');
    expect(r.html).toContain('Alerts for');
    expect(r.html).not.toMatch(/<script[^>]+src=/);
  });

  it('builds an Angular CLI app (angular.json, no Vite config) with its global styles', async () => {
    const dir = mkdtempSync(join(appDir, '.cli-'));
    try {
      cpSync(join(appDir, 'src'), join(dir, 'src'), { recursive: true });
      cpSync(join(appDir, 'tsconfig.app.json'), join(dir, 'tsconfig.app.json'));
      writeFileSync(join(dir, 'src/main.ts'), readFileSync(join(appDir, 'src/main.ts'), 'utf8').replace("import './styles.css';\n", ''));
      writeFileSync(join(dir, 'src/index.html'), '<!doctype html><html><body><wp-root></wp-root></body></html>');
      writeFileSync(join(dir, 'angular.json'), JSON.stringify({ projects: { watchpost: { architect: { build: { options: { tsConfig: 'tsconfig.app.json', styles: ['src/styles.css'] } } } } } }));
      const r = await extractWidget({ app: dir, main: 'src/main.ts', widget: { ...spec, file: join(dir, 'src/app/alerts-table.ts') }, apiOrigins: ['https://api.watchpost.example'] });
      expect(r.framework).toBe('angular');
      expect(r.html).toContain('<wp-root></wp-root>');
      expect(r.html).toContain('.wp-card');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
