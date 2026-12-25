// A widget whose code is larger than a page Cordon serves (an admin dashboard, say: 4 MB of code it runs at
// start, translations, editors and icons it loads later, and its fonts) goes into the agent in parts. The
// page carries its styles and a small loader; the loader asks Cordon for each part through the host's
// bridge, the same way the app's API calls go (facet_part, with the open view's key), and runs it as an
// inline script, which the host's CSP allows where it refuses every fetch. The app's own lazy imports load
// their parts when the app asks for them, and a font loads when the page first draws text in it.

/** The app-only tool Cordon answers with one part of the open widget's page. */
export const PART_TOOL = 'facet_part';

/** A font kept out of the page: its file among the parts, and the family its @font-face rule names. */
export interface FontPart {
  readonly file: string;
  readonly family: string;
}

/** What the loader needs to know about the parts: which to run first, what each needs, the fonts. */
export interface PartsPlan {
  readonly entry: string;
  /** For each part, the parts it requires as it runs (its static imports). */
  readonly deps: Readonly<Record<string, readonly string[]>>;
  /** A part too large for one call comes in this many pieces, named <part>~0, <part>~1 and so on. */
  readonly pieces?: Readonly<Record<string, number>> | undefined;
  readonly fonts: readonly FontPart[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One chunk of the app's CommonJS build as a part: a script that registers the chunk's code with the
 * loader, where each lazy import of another chunk (`import("./p.js")`, or the
 * `Promise.resolve().then(() => require("./p.js"))` the build makes of it) asks the loader for that part.
 */
export function wrapPart(file: string, code: string, dynamicImports: readonly string[]): string {
  let out = code;
  for (const d of dynamicImports) {
    const q = `(["'\`])\\./${esc(d)}\\1`;
    out = out
      .replace(new RegExp(`Promise\\.resolve\\(\\)\\.then\\(\\s*(?:function\\s*\\(\\)\\s*\\{\\s*return\\s+require\\(\\s*${q}\\s*\\)\\s*;?\\s*\\}|\\(\\)\\s*=>\\s*require\\(\\s*${q.replace('\\1', '\\2')}\\s*\\))\\s*\\)`, 'g'), () => `__cordon.import(${JSON.stringify(d)})`)
      .replace(new RegExp(`\\bimport\\(\\s*${q}\\s*\\)`, 'g'), () => `__cordon.import(${JSON.stringify(d)})`);
  }
  return `__cordon.define(${JSON.stringify(file)},function(module,exports,require){${out}\n});`;
}

type Factory = (this: unknown, module: { exports: unknown }, exports: unknown, require: (spec: string) => unknown) => void;

interface Loader {
  define(file: string, fn: Factory): void;
  require(spec: string): unknown;
  import(spec: string): Promise<unknown>;
}

/**
 * The loader, inside the page. `fetchPart` gets one part's text from Cordon. `start()` fetches the parts the
 * entry needs, all at once, then runs the entry.
 */
export function installParts(g: typeof globalThis, plan: PartsPlan, fetchPart: (file: string) => Promise<string>): { start(): Promise<void> } & Loader {
  const factories = new Map<string, Factory>();
  const modules = new Map<string, { exports: unknown }>();
  const fetched = new Map<string, Promise<void>>();
  const norm = (spec: string) => spec.replace(/^\.\//, '');
  const run = (text: string) => {
    const s = g.document.createElement('script');
    s.textContent = text;
    g.document.head.append(s);
    s.remove();
  };
  const fetchOnce = (file: string) => {
    let p = fetched.get(file);
    if (p === undefined) {
      const n = plan.pieces?.[file];
      const text = n === undefined ? fetchPart(file) : Promise.all(Array.from({ length: n }, (_, i) => fetchPart(`${file}~${String(i)}`))).then((all) => all.join(''));
      p = text.then((text) => {
        run(text);
        if (!factories.has(file)) throw new Error(`Cordon: part ${file} did not load`);
      });
      fetched.set(file, p);
      p.catch(() => fetched.delete(file));
    }
    return p;
  };
  // A part and every part it needs, fetched together: a part only registers its code, so their order does
  // not matter, and a cycle among them cannot wait on itself.
  const ensure = async (file: string) => {
    const need = new Set<string>();
    const walk = (f: string) => {
      if (need.has(f)) return;
      need.add(f);
      for (const d of plan.deps[f] ?? []) walk(norm(d));
    };
    walk(file);
    await Promise.all([...need].filter((f) => !factories.has(f)).map(fetchOnce));
  };
  const req = (spec: string): unknown => {
    const file = norm(spec);
    const hit = modules.get(file);
    if (hit !== undefined) return hit.exports;
    const fn = factories.get(file);
    if (fn === undefined) throw new Error(`Cordon: part ${file} was needed before it arrived`);
    const m = { exports: {} as unknown };
    modules.set(file, m);
    fn.call(m.exports, m, m.exports, req);
    return m.exports;
  };
  const loader: Loader = {
    define: (file, fn) => void factories.set(file, fn),
    require: req,
    import: async (spec) => {
      await ensure(norm(spec));
      return req(spec);
    },
  };
  (g as unknown as { __cordon: Loader }).__cordon = loader;
  if (plan.fonts.length > 0) fontsOnDemand(g, plan.fonts, fetchPart);
  return { ...loader, start: async () => {
    await ensure(plan.entry);
    req(plan.entry);
  } };
}

/**
 * Each @font-face rule whose font went into the parts names a local font that does not exist, so the page
 * draws with the fallback until the font arrives. When the browser first wants one (it tries the rule and
 * fails), the loader fetches the font and adds it under the same family, style, weight and range.
 */
function fontsOnDemand(g: typeof globalThis, fonts: readonly FontPart[], fetchPart: (file: string) => Promise<string>): void {
  const set = g.document.fonts as FontFaceSet & Iterable<FontFace>;
  const family = (s: string) => s.replace(/^\s*["']|["']\s*$/g, '').trim().toLowerCase();
  const ours = new Set<FontFace>();
  const byFace = new Map<FontFace, FontPart>();
  const asked = new Set<string>();
  // The rules' faces are in the set in the order of the stylesheet, the same order as `fonts`.
  const match = () => {
    const used = new Set(byFace.values());
    for (const face of set) {
      if (ours.has(face) || byFace.has(face)) continue;
      const f = fonts.find((x) => !used.has(x) && family(x.family) === family(face.family));
      if (f !== undefined) {
        byFace.set(face, f);
        used.add(f);
      }
    }
  };
  const want = (face: FontFace, f: FontPart) => {
    if (asked.has(f.file)) return;
    asked.add(f.file);
    void fetchPart(f.file).then((url) => {
      const bin = g.atob(url.slice(url.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const real = new g.FontFace(face.family, bytes.buffer, { style: face.style, weight: face.weight, stretch: face.stretch, unicodeRange: face.unicodeRange, display: face.display, featureSettings: face.featureSettings });
      ours.add(real);
      set.add(real);
    }).catch(() => asked.delete(f.file));
  };
  const scan = () => {
    match();
    for (const [face, f] of byFace) if (face.status === 'loading' || face.status === 'error') want(face, f);
  };
  set.addEventListener('loading', scan);
  set.addEventListener('loadingerror', scan);
  // A browser may settle a missing local font without either event: look again a few times as the page starts.
  let n = 0;
  const timer = g.setInterval(() => {
    scan();
    if (++n >= 20) g.clearInterval(timer);
  }, 500);
}
