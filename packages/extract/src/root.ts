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
  readonly router: 'BrowserRouter' | 'HashRouter' | 'RouterProvider' | 'vue-router' | 'svelte-spa-router' | '@angular/router' | 'none';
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
export function widgetEntry(mainFile: string, source: string, widget: WidgetSpec, runtimeImport: string): WidgetEntry {
  const sf = ts.createSourceFile(mainFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = importsOf(sf);
  const call = findRender(sf);
  const tree = unwrap(call.arguments[0] as ts.Expression) as ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment;
  const pattern = widget.pattern ?? widget.route;
  const route = JSON.stringify(widget.route);
  let router = 'none' as WidgetEntry['router'];
  let routerModule = 'react-router';
  const edits: { start: number; end: number; text: string }[] = [];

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
  visit(tree);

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

  let body = source;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) body = body.slice(0, e.start) + e.text + body.slice(e.end);

  const mount = /getElementById\(\s*['"]([^'"]+)['"]\s*\)/.exec(call.getText(sf));
  if (!isAbsolute(widget.file)) throw new Error('widget.file must be an absolute path');
  const head = [
    `import ${JSON.stringify(runtimeImport)};`,
    `import { ${widget.exportName} as ${W} } from ${JSON.stringify(widget.file)};`,
  ];
  if (router === 'BrowserRouter' || router === 'HashRouter') head.push(`import { MemoryRouter as __CordonMemoryRouter, Routes as __CordonRoutes, Route as __CordonRoute } from ${JSON.stringify(routerModule)};`);
  if (router === 'RouterProvider') head.push(`import { createMemoryRouter as __cordonCreateMemoryRouter } from ${JSON.stringify(routerModule)};`);
  return { code: `${head.join('\n')}\n${body}`, mountId: mount?.[1] ?? 'root', router };
}
