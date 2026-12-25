import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { installParts, wrapPart, type PartsPlan } from './parts';

describe('wrapPart', () => {
  it("registers the chunk with the loader and sends its lazy imports there, leaving its static requires as they are", () => {
    const code = 'const e=require("./p-a.js");const l=()=>Promise.resolve().then(()=>require("./p-lazy.js"));const m=()=>import(`./p-other.js`);exports.x=e.y;';
    const w = wrapPart('widget.js', code, ['p-lazy.js', 'p-other.js']);
    expect(w.startsWith('__cordon.define("widget.js",function(module,exports,require){')).toBe(true);
    expect(w).toContain('require("./p-a.js")');
    expect(w).toContain('const l=()=>__cordon.import("p-lazy.js");');
    expect(w).toContain('const m=()=>__cordon.import("p-other.js");');
    expect(w).not.toContain('import(`');
  });
});

/** A page with just enough DOM: a script added to the head runs at once, as an inline script does. */
function fakePage() {
  const g = {} as Record<string, unknown>;
  g.document = {
    createElement: () => ({ textContent: '', remove: () => undefined }),
    head: { append: (s: { textContent: string }) => runInNewContext(s.textContent, { __cordon: g.__cordon }) },
  };
  return g as unknown as typeof globalThis;
}

describe('installParts', () => {
  it('fetches the parts the entry needs, in pieces where it has them, and the lazy ones only when the app asks', async () => {
    const parts: Record<string, string> = {
      'widget.js': wrapPart('widget.js', 'const a=require("./p-a.js");exports.ran=a.hello("entry");exports.later=()=>import("./p-lazy.js");', ['p-lazy.js']),
      'p-lazy.js': wrapPart('p-lazy.js', 'const a=require("./p-a.js");exports.word=a.hello("lazy");', []),
    };
    const big = wrapPart('p-a.js', 'exports.hello=(w)=>"hello "+w;', []);
    parts['p-a.js~0'] = big.slice(0, 20);
    parts['p-a.js~1'] = big.slice(20);
    const plan: PartsPlan = { entry: 'widget.js', deps: { 'widget.js': ['p-a.js'], 'p-lazy.js': ['p-a.js', 'widget.js'], 'p-a.js': [] }, pieces: { 'p-a.js': 2 }, fonts: [] };
    const asked: string[] = [];
    const g = fakePage();
    const loader = installParts(g, plan, async (f) => {
      asked.push(f);
      const p = parts[f];
      if (p === undefined) throw new Error(`no ${f}`);
      return p;
    });
    await loader.start();
    expect(asked.sort()).toEqual(['p-a.js~0', 'p-a.js~1', 'widget.js']);
    const entry = loader.require('./widget.js') as { ran: string; later: () => Promise<{ word: string }> };
    expect(entry.ran).toBe('hello entry');
    expect((await entry.later()).word).toBe('hello lazy');
    expect(asked).toContain('p-lazy.js');
    expect(asked.filter((a) => a === 'widget.js')).toHaveLength(1);
  });

  it('says which part did not come', async () => {
    const loader = installParts(fakePage(), { entry: 'widget.js', deps: {}, fonts: [] }, async () => '/* not a part */');
    await expect(loader.start()).rejects.toThrow(/part widget\.js did not load/);
  });
});

describe('splitFonts', () => {
  it('keeps each rule but takes its font (the WOFF2 one) into the parts', async () => {
    const { splitFonts } = await import('./build');
    const css = '.a{color:red}@font-face{font-family:"Inter";font-weight:500;src:url(data:font/woff2;base64,AAA=) format("woff2"),url(data:font/woff;base64,BBB=) format("woff")}@font-face{font-family:Mono;src:url(https://fonts.example/m.woff2)}';
    const r = splitFonts(css);
    expect(r.fonts).toEqual([{ file: 'font-0', family: '"Inter"', data: 'data:font/woff2;base64,AAA=' }]);
    expect(r.css).toBe('.a{color:red}@font-face{font-family:"Inter";font-weight:500;src:local("cordon-font-0")}@font-face{font-family:Mono;src:url(https://fonts.example/m.woff2)}');
  });
});
