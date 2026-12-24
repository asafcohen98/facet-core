// The Angular side of the extractor. An Angular app provides what its components need at the root
// (`bootstrapApplication(App, appConfig)` or an NgModule): the router, HttpClient, TanStack Query, its own
// services and tokens. So the app is bootstrapped as it is, and the router is changed where it is imported:
// every `import ... from '@angular/router'` resolves to a module that re-exports the real one, but whose
// `provideRouter` (and `RouterModule.forRoot`) get one route, the widget at its page, an in-memory location
// that opens there, and the app's own router features (component input binding and the rest). The app's
// layout around the router outlet stays mounted, since it may hold providers, but is hidden. Nothing is
// mocked.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import ts from 'typescript';
import type { WidgetEntry, WidgetSpec } from './root';
import { ISOLATE } from './svelte';

const W = '__CordonWidget';
export const ANGULAR_ROUTER = '@angular/router';
const BOOTSTRAPS: readonly (readonly [string, string])[] = [
  ['@angular/platform-browser', 'bootstrapApplication'],
  ['@angular/platform-browser', 'platformBrowser'],
  ['@angular/platform-browser-dynamic', 'platformBrowserDynamic'],
];

function imported(sf: ts.SourceFile, module: string, name: string): boolean {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== module) continue;
    const b = st.importClause?.namedBindings;
    if (b !== undefined && ts.isNamedImports(b) && b.elements.some((el) => (el.propertyName ?? el.name).text === name)) return true;
  }
  return false;
}

/** True when the file starts an Angular app: it imports bootstrapApplication or a browser platform. */
export function isAngularRoot(source: string): boolean {
  const sf = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return BOOTSTRAPS.some(([m, n]) => imported(sf, m, n));
}

/** The root element the app bootstraps into, read from its index.html (the first custom element in body). */
export function angularRootTag(appDir: string): string {
  for (const f of ['index.html', 'src/index.html']) {
    const p = join(appDir, f);
    if (!existsSync(p)) continue;
    const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(readFileSync(p, 'utf8'))?.[1] ?? '';
    const tag = /<([a-z][a-z0-9]*-[a-z0-9-]*)[\s>]/i.exec(body)?.[1];
    if (tag !== undefined) return tag.toLowerCase();
  }
  return 'app-root';
}

const importWidget = (widget: WidgetSpec) =>
  `import ${widget.exportName === 'default' ? W : `{ ${widget.exportName} as ${W} }`} from ${JSON.stringify(widget.file)};`;

export function angularWidgetEntry(mainFile: string, source: string, widget: WidgetSpec, runtimeImport: string, rootTag: string): WidgetEntry {
  if (!isAngularRoot(source)) throw new Error(`${mainFile}: found no bootstrapApplication or platformBrowser imported from Angular. Point --main at the file that starts the app.`);
  if (!isAbsolute(widget.file)) throw new Error('widget.file must be an absolute path');
  const sf = ts.createSourceFile(mainFile, source, ts.ScriptTarget.Latest, true, /\.m?js$/.test(mainFile) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const edits: { start: number; end: number; text: string }[] = [];
  const base = dirname(mainFile);
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.moduleSpecifier.text.startsWith('.')) {
      edits.push({ start: st.moduleSpecifier.getStart(sf), end: st.moduleSpecifier.getEnd(), text: JSON.stringify(resolve(base, st.moduleSpecifier.text)) });
    }
  }
  let body = source;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) body = body.slice(0, e.start) + e.text + body.slice(e.end);
  // Once the widget's element is on the page (the router renders it after the app starts), everything
  // around it is hidden. A component with no selector renders as <ng-component>.
  const head = [
    `import ${JSON.stringify(runtimeImport)};`,
    importWidget(widget),
    `import { reflectComponentType as __cordonReflect } from '@angular/core';`,
    `{`,
    `  const sel = __cordonReflect(${W})?.selector || 'ng-component';`,
    `  const isolate = ${ISOLATE};`,
    `  const look = () => { const el = document.querySelector(sel); if (el) isolate(el); return el !== null; };`,
    `  if (!look()) { const mo = new MutationObserver(() => { if (look()) mo.disconnect(); }); mo.observe(document.documentElement, { childList: true, subtree: true }); }`,
    `}`,
  ];
  return { code: `${head.join('\n')}\n${body}`, mountId: '', mountTag: rootTag, router: 'none' };
}

/** The stand-in for '@angular/router': the real module, with the app's routes replaced by the widget's. */
export function angularRouterShim(widget: WidgetSpec): string {
  const pattern = (widget.pattern ?? widget.route).split('?')[0]?.replace(/^\/+/, '') ?? '';
  return [
    `export * from '@angular/router';`,
    `import * as __cordonReal from '@angular/router';`,
    `import { makeEnvironmentProviders as __cordonEnv } from '@angular/core';`,
    // An agent's frame has no page address of its own (about:srcdoc), so the location lives in memory.
    `import { provideLocationMocks as __cordonLocation } from '@angular/common/testing';`,
    importWidget(widget),
    `const __cordonRoutes = () => [`,
    `  { path: ${JSON.stringify(pattern)}, component: ${W} },`,
    `  { path: '**', redirectTo: ${JSON.stringify(widget.route)} },`,
    `];`,
    `export function provideRouter(routes, ...features) {`,
    `  return __cordonEnv([__cordonReal.provideRouter(__cordonRoutes(), ...features), ...__cordonLocation()]);`,
    `}`,
    `const __cordonForRoot = __cordonReal.RouterModule.forRoot;`,
    `__cordonReal.RouterModule.forRoot = function (routes, config) {`,
    `  const m = __cordonForRoot.call(this, __cordonRoutes(), { ...config, useHash: false });`,
    `  return { ...m, providers: [...(m.providers ?? []), ...__cordonLocation()] };`,
    `};`,
  ].join('\n');
}

interface CliBuildOptions {
  readonly tsConfig?: string;
  readonly styles?: readonly (string | { readonly input: string; readonly inject?: boolean })[];
}

/** The build options of an Angular CLI app (angular.json), for an app that has no Vite config. */
export function angularCliBuild(appDir: string): CliBuildOptions | undefined {
  const p = join(appDir, 'angular.json');
  if (!existsSync(p)) return undefined;
  const ws = JSON.parse(readFileSync(p, 'utf8')) as { projects?: Record<string, { architect?: { build?: { options?: CliBuildOptions } } }> };
  return Object.values(ws.projects ?? {})[0]?.architect?.build?.options ?? {};
}

/** The global stylesheets an Angular CLI app lists, as imports for the entry. */
export function angularCliStyleImports(appDir: string, options: CliBuildOptions): string[] {
  return (options.styles ?? [])
    .filter((s) => typeof s === 'string' || s.inject !== false)
    .map((s) => `import ${JSON.stringify(resolve(appDir, typeof s === 'string' ? s : s.input))};`);
}
