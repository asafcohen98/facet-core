// Reads a React app's root (the file that calls root.render(...)) and writes the entry for one widget:
// the same file, with the same imports, start-up code and providers (store, query client, theme, i18n),
// where only the router changes. A browser router becomes a memory router that opens at the widget's
// page, and the router's children (the whole app UI) become one route that shows the widget. Nothing is
// mocked: the widget runs inside the app's own providers.
import { dirname, isAbsolute, resolve } from 'node:path';
import ts from 'typescript';

export interface WidgetSpec {
  /** Absolute path of the file that exports the widget. */
  readonly file: string;
  /** Its export name. */
  readonly exportName: string;
  /** The page the widget opens at, such as /teams/northwind/alerts. */
  readonly route: string;
  /** The route pattern the widget reads its params from, such as /teams/:teamId/alerts. Defaults to route. */
  readonly pattern?: string | undefined;
}

export interface WidgetEntry {
  /** The entry module's source. */
  readonly code: string;
  /** The id of the element the app mounts into, for the page template. */
  readonly mountId: string;
  /** Or the element itself, for a framework that bootstraps into a tag (Angular's app-root). */
  readonly mountTag?: string | undefined;
  /** Which router it found and swapped, or none. */
  readonly router: 'BrowserRouter' | 'HashRouter' | 'RouterProvider' | 'react-router@5' | 'vue-router' | 'svelte-spa-router' | '@angular/router' | 'none';
}

export interface ReactRootOptions {
  /** The major version of the app's react-router, when it has one. */
  readonly routerMajor?: number | undefined;
  /** The element in the root file that holds the app's pages, when it can't be found on its own. */
  readonly outlet?: string | undefined;
}

const ROUTER_TAGS = new Set(['BrowserRouter', 'HashRouter']);
const ROUTER_MODULES = new Set(['react-router', 'react-router-dom']);
const W = '__CordonWidget';

function unwrap(node: ts.Expression): ts.Expression {
  let n = node;
  for (;;) {
    if (ts.isParenthesizedExpression(n)) n = n.expression;
    // `render(dev ? <StrictMode><App /></StrictMode> : <App />)`: the build the page is made from is a
    // production one, so the branch taken there is the second.
    else if (ts.isConditionalExpression(n) && isJsx(unwrap(n.whenFalse))) n = n.whenFalse;
    else return n;
  }
}

function findRender(sf: ts.SourceFile): ts.CallExpression {
  let found: ts.CallExpression | undefined;
  const visit = (node: ts.Node) => {
    if (found !== undefined) return;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'render') {
      const arg = node.arguments[0];
      if (arg !== undefined && isJsx(unwrap(arg))) {
        found = node;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (found === undefined) throw new Error(`${sf.fileName}: found no root.render(<...>) call. Point --main at the file that mounts the app.`);
  return found;
}

function isJsx(n: ts.Node): n is ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment {
  return ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);
}

function tagName(n: ts.JsxElement | ts.JsxSelfClosingElement): string {
  return (ts.isJsxElement(n) ? n.openingElement.tagName : n.tagName).getText();
}

/** Where each imported name comes from, by local name. */
function importsOf(sf: ts.SourceFile): Map<string, { module: string; imported: string }> {
  const out = new Map<string, { module: string; imported: string }>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const bindings = st.importClause?.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) out.set(el.name.text, { module: st.moduleSpecifier.text, imported: (el.propertyName ?? el.name).text });
    }
  }
  return out;
}

/**
 * Builds the widget entry from the root file's source. `runtimeImport` is the module that installs Cordon's
 * network layer; it is imported first, so it runs before any of the app's own code.
 */
export function widgetEntry(mainFile: string, source: string, widget: WidgetSpec, runtimeImport: string, opts: ReactRootOptions = {}): WidgetEntry {
  const sf = ts.createSourceFile(mainFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = importsOf(sf);
  const call = findRender(sf);
  const tree = unwrap(call.arguments[0] as ts.Expression) as ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment;
  const pattern = widget.pattern ?? widget.route;
  const route = JSON.stringify(widget.route);
  let router = 'none' as WidgetEntry['router'];
  let routerModule = 'react-router';
  const edits: { start: number; end: number; text: string }[] = [];

  if (opts.routerMajor !== undefined && opts.routerMajor < 6) {
    // React Router 5: the app's history (made with createBrowserHistory, by its own code or by a
    // BrowserRouter) is a memory one at the widget's page (see historyShim), so its router stays as it is,
    // with the providers inside it. Only the part that shows the app's pages gives way to the widget.
    const outlet = findOutlet(sf, tree, imports, opts.outlet);
    routerModule = [...imports.values()].some((i) => i.module === 'react-router-dom') ? 'react-router-dom' : 'react-router';
    router = 'react-router@5';
    edits.push({ start: outlet.getStart(sf), end: outlet.getEnd(), text: `<__CordonRoute path=${JSON.stringify(pattern)} component={${W}} />` });
  }

  const visit = (node: ts.Node) => {
    if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && router === 'none') {
      const name = tagName(node);
      const from = imports.get(name);
      if (from !== undefined && ROUTER_MODULES.has(from.module) && ROUTER_TAGS.has(from.imported)) {
        router = from.imported as 'BrowserRouter' | 'HashRouter';
        routerModule = from.module;
        edits.push({ start: node.getStart(sf), end: node.getEnd(), text: `<__CordonMemoryRouter initialEntries={[${route}]}><__CordonRoutes><__CordonRoute path=${JSON.stringify(pattern)} element={<${W} />} /></__CordonRoutes></__CordonMemoryRouter>` });
        return;
      }
      if (from !== undefined && ROUTER_MODULES.has(from.module) && from.imported === 'RouterProvider') {
        router = 'RouterProvider';
        routerModule = from.module;
        edits.push({ start: node.getStart(sf), end: node.getEnd(), text: `<${name} router={__cordonCreateMemoryRouter([{ path: ${JSON.stringify(pattern)}, element: <${W} /> }], { initialEntries: [${route}] })} />` });
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  if (router === 'none') visit(tree);

  if (router === 'none') {
    // No router: the innermost element of the provider chain is the app; the widget takes its place.
    let leaf: ts.Node = tree;
    for (;;) {
      if (!ts.isJsxElement(leaf) && !ts.isJsxFragment(leaf)) break;
      const kids = leaf.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
      const only = kids.length === 1 ? kids[0] : undefined;
      if (only === undefined || !(ts.isJsxElement(only) || ts.isJsxSelfClosingElement(only))) break;
      leaf = only;
    }
    edits.push({ start: leaf.getStart(sf), end: leaf.getEnd(), text: `<${W} />` });
  }

  // Relative imports become absolute, so the entry can live anywhere.
  const base = dirname(mainFile);
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      if (spec.startsWith('.')) edits.push({ start: st.moduleSpecifier.getStart(sf), end: st.moduleSpecifier.getEnd(), text: JSON.stringify(resolve(base, spec)) });
    }
  }
  // A page the app loads lazily (`const Orders = lazy(() => import('./orders'))`) is marked pure, so that
  // once the widget stands in for the app's pages, the pages it no longer shows are left out of the build.
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      const init = d.initializer;
      if (init === undefined || !ts.isCallExpression(init)) continue;
      const callee = init.expression.getText(sf);
      if (/^(React\.)?lazy$|^loadable$/.test(callee)) edits.push({ start: init.getStart(sf), end: init.getStart(sf), text: '/* @__PURE__ */ ' });
    }
  }
  // And so do its lazy ones, `import('./section')`.
  const dynamic = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = n.arguments[0];
      if (arg !== undefined && ts.isStringLiteralLike(arg) && arg.text.startsWith('.')) edits.push({ start: arg.getStart(sf), end: arg.getEnd(), text: JSON.stringify(resolve(base, arg.text)) });
    }
    ts.forEachChild(n, dynamic);
  };
  dynamic(sf);

  let body = source;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) body = body.slice(0, e.start) + e.text + body.slice(e.end);

  // The element it mounts into, by `getElementById('root')` or `querySelector('#root')`, in the render call
  // or the createRoot(...) before it.
  const mount = /getElementById\(\s*['"]([^'"]+)['"]\s*\)|querySelector\(\s*['"]#([\w-]+)['"]\s*\)/.exec(call.getText(sf)) ?? /createRoot\(\s*document\.(?:getElementById\(\s*['"]([^'"]+)['"]|querySelector\(\s*['"]#([\w-]+)['"])/.exec(source);
  if (!isAbsolute(widget.file)) throw new Error('widget.file must be an absolute path');
  const head = [
    `import ${JSON.stringify(runtimeImport)};`,
    `import { ${widget.exportName} as ${W} } from ${JSON.stringify(widget.file)};`,
  ];
  if (router === 'BrowserRouter' || router === 'HashRouter') head.push(`import { MemoryRouter as __CordonMemoryRouter, Routes as __CordonRoutes, Route as __CordonRoute } from ${JSON.stringify(routerModule)};`);
  if (router === 'react-router@5') head.push(`import { Route as __CordonRoute } from ${JSON.stringify(routerModule)};`);
  if (router === 'RouterProvider') head.push(`import { createMemoryRouter as __cordonCreateMemoryRouter } from ${JSON.stringify(routerModule)};`);
  return { code: `${head.join('\n')}\n${body}`, mountId: mount?.[1] ?? mount?.[2] ?? 'root', router };
}

type Jsx = ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment;

/** The JSX a component declared in this file returns, for `const App = () => (<...>)` or `function App() { return <...>; }`. */
function localBody(sf: ts.SourceFile, name: string): Jsx | undefined {
  const fromFn = (fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration): Jsx | undefined => {
    const b = fn.body;
    if (b === undefined) return undefined;
    if (!ts.isBlock(b)) {
      const e = unwrap(b);
      return isJsx(e) ? e : undefined;
    }
    const ret = b.statements.find(ts.isReturnStatement);
    const e = ret?.expression === undefined ? undefined : unwrap(ret.expression);
    return e !== undefined && isJsx(e) ? e : undefined;
  };
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) return fromFn(st);
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || d.name.text !== name || d.initializer === undefined) continue;
      const init = unwrap(d.initializer);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return fromFn(init);
    }
  }
  return undefined;
}

/** The elements a JSX node holds directly. */
function kidsOf(n: Jsx): (ts.JsxElement | ts.JsxSelfClosingElement)[] {
  if (ts.isJsxSelfClosingElement(n)) return [];
  return n.children.filter((c): c is ts.JsxElement | ts.JsxSelfClosingElement => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c));
}

function depth(n: Jsx): number {
  const k = kidsOf(n);
  return k.length === 0 ? 0 : 1 + Math.max(...k.map(depth));
}

/**
 * Where a React Router 5 app shows its pages: the element named by `outlet`, else its <Switch>, else the
 * end of the longest chain of providers (the app's routes component, with toasts and the like beside it).
 * A root that renders a component declared in the same file (`<App />`) is read through to that component.
 */
function findOutlet(sf: ts.SourceFile, tree: Jsx, imports: ReadonlyMap<string, { module: string; imported: string }>, outlet: string | undefined): ts.JsxElement | ts.JsxSelfClosingElement {
  let root: Jsx = tree;
  for (let i = 0; i < 5 && ts.isJsxSelfClosingElement(root); i++) {
    const body = localBody(sf, tagName(root));
    if (body === undefined) break;
    root = body;
  }
  const all: (ts.JsxElement | ts.JsxSelfClosingElement)[] = [];
  const walk = (n: ts.Node) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) all.push(n);
    ts.forEachChild(n, walk);
  };
  walk(root);
  if (outlet !== undefined) {
    const named = all.find((n) => tagName(n) === outlet);
    if (named === undefined) throw new Error(`${sf.fileName}: found no <${outlet}> in the tree the app renders.`);
    return named;
  }
  const sw = all.find((n) => {
    const from = imports.get(tagName(n));
    return from !== undefined && ROUTER_MODULES.has(from.module) && from.imported === 'Switch';
  });
  if (sw !== undefined) return sw;
  let at: Jsx = root;
  for (;;) {
    const k = kidsOf(at);
    if (k.length === 0) break;
    at = k.reduce((best, c) => (depth(c) > depth(best) ? c : best));
  }
  if (at === root || ts.isJsxFragment(at)) throw new Error(`${sf.fileName}: could not tell which element shows the app's pages. Name it with --outlet.`);
  return at;
}

/**
 * The stand-in for the 'history' package (v4, React Router 5's): the real one, where a browser or hash
 * history is a memory one that opens at the widget's page, since the page has no address of its own.
 */
export function historyShim(widget: WidgetSpec, real: string): string {
  const route = JSON.stringify(widget.route);
  return [
    `export * from ${JSON.stringify(real)};`,
    `import { createMemoryHistory } from ${JSON.stringify(real)};`,
    `export function createBrowserHistory() { return createMemoryHistory({ initialEntries: [${route}] }); }`,
    `export function createHashHistory() { return createMemoryHistory({ initialEntries: [${route}] }); }`,
  ].join('\n');
}
