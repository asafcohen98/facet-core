// The Svelte side of the extractor. A Svelte app usually keeps its providers (Svelte Query's
// QueryClientProvider, contexts set with setContext) in its App component, around the router, so the app
// is mounted as it is, and the router is changed where it is imported: every `import ... from
// 'svelte-spa-router'` resolves to CordonRouter.svelte, which shows only the widget, with its page's
// params, and hides the app's layout around it (nav, header). The other exports of the router module are
// the real ones. An app with no router mounts the widget in place of App. Nothing is mocked.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { WidgetEntry, WidgetSpec } from './root';

const W = '__CordonWidget';
const SLOT = '__CORDON_SVELTE__';
/** The router Cordon supports in Svelte apps, and the component that stands in for it. */
export const SVELTE_ROUTER = 'svelte-spa-router';
export const SVELTE_ROUTER_SHIM = fileURLToPath(new URL('./svelte/CordonRouter.svelte', import.meta.url));

function localImport(sf: ts.SourceFile, module: string, name: string): string | undefined {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== module) continue;
    const b = st.importClause?.namedBindings;
    if (b !== undefined && ts.isNamedImports(b)) for (const el of b.elements) if ((el.propertyName ?? el.name).text === name) return el.name.text;
  }
  return undefined;
}

/** True when the file mounts a Svelte app: it imports mount (or hydrate) from 'svelte'. */
export function isSvelteRoot(source: string): boolean {
  const sf = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return localImport(sf, 'svelte', 'mount') !== undefined || localImport(sf, 'svelte', 'hydrate') !== undefined;
}

/** The params a page would have: `/teams/:teamId/alerts` at `/teams/northwind/alerts` gives `{ teamId: 'northwind' }`. */
export function paramsOf(pattern: string, route: string): Record<string, string> {
  const want = pattern.split('?')[0]?.split('/') ?? [];
  const got = route.split('?')[0]?.split('/') ?? [];
  const out: Record<string, string> = {};
  want.forEach((seg, i) => {
    const value = got[i];
    if (seg.startsWith(':') && value !== undefined && value !== '') out[seg.slice(1).replace(/\?$/, '')] = decodeURIComponent(value);
  });
  return out;
}

/** Whether any source file under the app's src imports the router Cordon stands in for. */
export function usesSvelteRouter(appDir: string): boolean {
  const walk = (dir: string): boolean => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (walk(p)) return true;
      } else if (['.svelte', '.ts', '.js'].includes(extname(name)) && readFileSync(p, 'utf8').includes(`'${SVELTE_ROUTER}'`)) return true;
    }
    return false;
  };
  try {
    return walk(join(appDir, 'src'));
  } catch {
    return false;
  }
}

/**
 * Hides everything around the widget, at every level up to <body>, and anything added there later: the
 * app's layout stays mounted (its components hold the providers) but is not shown.
 */
export const ISOLATE = `(el) => {
  const hide = (n) => { if (n instanceof HTMLElement && !['SCRIPT', 'STYLE', 'LINK'].includes(n.tagName)) n.style.setProperty('display', 'none', 'important'); };
  for (let node = el; node && node.parentElement && node !== document.body; node = node.parentElement) {
    const keep = node;
    for (const sib of keep.parentElement.children) if (sib !== keep) hide(sib);
    new MutationObserver((records) => { for (const r of records) for (const n of r.addedNodes) if (n !== keep) hide(n); }).observe(keep.parentElement, { childList: true });
  }
}`;

export function svelteWidgetEntry(mainFile: string, source: string, widget: WidgetSpec, runtimeImport: string, routed: boolean): WidgetEntry {
  const kind = /\.m?js$/.test(mainFile) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(mainFile, source, ts.ScriptTarget.Latest, true, kind);
  const mount = localImport(sf, 'svelte', 'mount') ?? localImport(sf, 'svelte', 'hydrate');
  if (mount === undefined) throw new Error(`${sf.fileName}: found no mount imported from 'svelte'. Point --main at the file that mounts the app.`);
  const edits: { start: number; end: number; text: string }[] = [];
  let call: ts.CallExpression | undefined;
  const visit = (node: ts.Node) => {
    if (call !== undefined) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === mount) {
      call = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const rootArg = call?.arguments[0];
  if (call === undefined || rootArg === undefined) throw new Error(`${sf.fileName}: found no mount(App, ...) call. Point --main at the file that mounts the app.`);
  // With the router, the app mounts as it is and the stand-in router shows the widget. Without one, the
  // widget takes App's place.
  if (!routed) edits.push({ start: rootArg.getStart(sf), end: rootArg.getEnd(), text: W });

  const base = dirname(mainFile);
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      if (spec.startsWith('.')) edits.push({ start: st.moduleSpecifier.getStart(sf), end: st.moduleSpecifier.getEnd(), text: JSON.stringify(resolve(base, spec)) });
    }
  }
  let body = source;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) body = body.slice(0, e.start) + e.text + body.slice(e.end);

  const target = /getElementById\(\s*['"]([^'"]+)['"]\s*\)/.exec(call.getText(sf)) ?? /querySelector\(\s*['"]#([^'"]+)['"]\s*\)/.exec(call.getText(sf));
  if (!isAbsolute(widget.file)) throw new Error('widget.file must be an absolute path');
  const exported = widget.exportName === 'default' ? W : `{ ${widget.exportName} as ${W} }`;
  const head = [
    `import ${JSON.stringify(runtimeImport)};`,
    `import ${exported} from ${JSON.stringify(widget.file)};`,
    `globalThis.${SLOT} = { widget: ${W}, params: ${JSON.stringify(paramsOf(widget.pattern ?? widget.route, widget.route))}, isolate: ${ISOLATE} };`,
  ];
  return { code: `${head.join('\n')}\n${body}`, mountId: target?.[1] ?? 'app', router: routed ? SVELTE_ROUTER : 'none' };
}
