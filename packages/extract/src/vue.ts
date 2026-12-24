// The Vue side of the extractor. Reads a Vue app's root (the file that calls createApp(...).mount(...)) and
// writes the entry for one widget: the same file, with the same imports, start-up code and plugins (Pinia,
// Vue Query, i18n, the app's own plugins), where only the root component changes. The app's App.vue (its
// layout and every page) gives way to a root that shows the widget.
//
// The router is changed where it is made, not here: every `import ... from 'vue-router'` in the app resolves
// to `vueRouterShim`, whose createRouter keeps the app's options (guards added later still run) but takes a
// memory history that opens at the widget's page, and one route: the widget (its createWebHistory and
// createWebHashHistory give memory histories too). The app's own `router`
// variable is that router, so `app.use(router)` and `router.isReady()` work unchanged. Nothing is mocked.
import { dirname, isAbsolute, resolve } from 'node:path';
import ts from 'typescript';
import type { WidgetEntry, WidgetSpec } from './root';

const W = '__CordonWidget';
const ROOT = '__CordonRoot';
/** Where the entry leaves the widget and the shim leaves RouterView, for the root and the route to find. */
const SLOT = '__CORDON_VUE__';

/** True when the file mounts a Vue app: it imports createApp from 'vue'. */
export function isVueRoot(source: string): boolean {
  const sf = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return sf.statements.some(
    (st) =>
      ts.isImportDeclaration(st) &&
      ts.isStringLiteral(st.moduleSpecifier) &&
      st.moduleSpecifier.text === 'vue' &&
      st.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(st.importClause.namedBindings) &&
      st.importClause.namedBindings.elements.some((el) => (el.propertyName ?? el.name).text === 'createApp'),
  );
}

function localCreateApp(sf: ts.SourceFile): string | undefined {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== 'vue') continue;
    const b = st.importClause?.namedBindings;
    if (b !== undefined && ts.isNamedImports(b)) for (const el of b.elements) if ((el.propertyName ?? el.name).text === 'createApp') return el.name.text;
  }
  return undefined;
}

export function vueWidgetEntry(mainFile: string, source: string, widget: WidgetSpec, runtimeImport: string): WidgetEntry {
  const kind = /\.m?js$/.test(mainFile) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(mainFile, source, ts.ScriptTarget.Latest, true, kind);
  const createApp = localCreateApp(sf);
  if (createApp === undefined) throw new Error(`${sf.fileName}: found no createApp imported from 'vue'. Point --main at the file that mounts the app.`);
  const edits: { start: number; end: number; text: string }[] = [];

  let call: ts.CallExpression | undefined;
  const visit = (node: ts.Node) => {
    if (call !== undefined) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === createApp) {
      call = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const rootArg = call?.arguments[0];
  if (call === undefined || rootArg === undefined) throw new Error(`${sf.fileName}: found no createApp(App) call. Point --main at the file that mounts the app.`);
  // The root component gives way to the widget's root; createApp's second argument (root props) is kept.
  edits.push({ start: rootArg.getStart(sf), end: rootArg.getEnd(), text: ROOT });

  // Relative imports become absolute, so the entry can live anywhere.
  const base = dirname(mainFile);
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      if (spec.startsWith('.')) edits.push({ start: st.moduleSpecifier.getStart(sf), end: st.moduleSpecifier.getEnd(), text: JSON.stringify(resolve(base, spec)) });
    }
  }
  let body = source;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) body = body.slice(0, e.start) + e.text + body.slice(e.end);

  const mount = /\.mount\(\s*['"]#([^'"]+)['"]\s*\)/.exec(source);
  if (!isAbsolute(widget.file)) throw new Error('widget.file must be an absolute path');
  const exported = widget.exportName === 'default' ? W : `{ ${widget.exportName} as ${W} }`;
  const head = [
    `import ${JSON.stringify(runtimeImport)};`,
    `import ${exported} from ${JSON.stringify(widget.file)};`,
    `import { defineComponent as __cordonDefine, h as __cordonH } from 'vue';`,
    `const __cordonSlot = (globalThis.${SLOT} ??= {});`,
    `__cordonSlot.widget = ${W};`,
    // With vue-router, the shim's router shows the widget at its page; without, the root shows it directly.
    `const ${ROOT} = __cordonDefine({ name: 'CordonWidgetRoot', setup: () => () => (__cordonSlot.view === undefined ? __cordonH(${W}) : __cordonH(__cordonSlot.view)) });`,
  ];
  return { code: `${head.join('\n')}\n${body}`, mountId: mount?.[1] ?? 'app', router: 'none' };
}

/** The module every `import ... from 'vue-router'` in the app resolves to while the widget is built. */
export function vueRouterShim(widget: Pick<WidgetSpec, 'route' | 'pattern'>): string {
  const pattern = widget.pattern ?? widget.route;
  return [
    `export * from 'vue-router';`,
    `import { createRouter as __cordonRealRouter, createMemoryHistory as __cordonMemory, RouterView as __cordonRouterView } from 'vue-router';`,
    `import { h as __cordonH } from 'vue';`,
    // An agent's frame has no page address of its own (about:srcdoc), and a browser history writing one there
    // throws before the app starts, so the app's own history is a memory one too.
    `export function createWebHistory(base) { return __cordonMemory(base); }`,
    `export function createWebHashHistory(base) { return __cordonMemory(base); }`,
    `export function createRouter(options) {`,
    `  const slot = (globalThis.${SLOT} ??= {});`,
    `  const history = __cordonMemory(options.history?.base);`,
    `  history.replace(${JSON.stringify(widget.route)});`,
    `  slot.view = __cordonRouterView;`,
    `  const route = { path: ${JSON.stringify(pattern)}, component: { name: 'CordonWidgetRoute', setup: () => () => __cordonH(slot.widget) } };`,
    `  return __cordonRealRouter({ ...options, history, routes: [route] });`,
    `}`,
  ].join('\n');
}
