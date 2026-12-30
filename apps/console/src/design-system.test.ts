// Guards the design system (packages/ui/DESIGN_SYSTEM.md): the console is built from the shadcn/ui
// primitives in @facet/ui and the Cordon tokens, never from raw elements or raw colours.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const consoleSrc = here;
const uiSrc = join(repo, 'packages', 'ui', 'src');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/** Every line of every file that matches, as "path:line: text". */
function offences(list: readonly string[], pattern: RegExp): string[] {
  return list.flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((line, i) => {
    if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return [];
    return pattern.test(line) ? [`${relative(repo, f)}:${String(i + 1)}: ${line.trim().slice(0, 140)}`] : [];
  }));
}

const consoleFiles = files(consoleSrc);
const uiFiles = files(uiSrc);
// shadcn/ui's own primitives keep their stock classes (e.g. the dialog overlay's bg-black/50).
const uiOutsidePrimitives = uiFiles.filter((f) => !f.includes(join('components', 'ui')));

/** A colour written as a value: #hex, rgb(), hsl(), oklch() or a Tailwind arbitrary colour. */
const RAW_COLOUR = /#[0-9a-fA-F]{3,8}\b(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab)\(|-\[(?:#|rgb|hsl|oklch)/;
/** Tailwind's built-in palette instead of a Cordon token (text-red-500, bg-white, border-slate-200, ...). */
const PALETTE = /\b(?:bg|text|border|ring|outline|fill|stroke|from|to|via|divide|decoration|shadow|accent|caret)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)\b/;
/** Elements that have a shadcn/ui primitive in @facet/ui. */
const RAW_ELEMENT = /<(?:button|input|select|textarea|table|thead|tbody|tfoot|tr|th|td|dialog|progress)[\s>/]/;

describe('design system', () => {
  it('writes colours only in the token file (packages/ui/src/styles.css)', () => {
    expect(offences([...consoleFiles, ...uiFiles], RAW_COLOUR)).toEqual([]);
  });

  it('uses Cordon tokens, not Tailwind palette colours, outside the stock shadcn primitives', () => {
    expect(offences([...consoleFiles, ...uiOutsidePrimitives], PALETTE)).toEqual([]);
  });

  it('builds console screens from the @facet/ui primitives, not raw elements', () => {
    expect(offences(consoleFiles, RAW_ELEMENT)).toEqual([]);
  });

  it('styles the console with classes, not inline styles', () => {
    expect(offences(consoleFiles, /\bstyle=\{/)).toEqual([]);
  });

  it('imports UI only from @facet/ui (one component library)', () => {
    const imports = consoleFiles.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/from '(@radix-ui\/[^']+|@mui\/[^']+|@mantine\/[^']+|antd|@chakra-ui\/[^']+|react-bootstrap|@headlessui\/[^']+)'/g)].map((m) => `${relative(repo, f)}: ${m[1] ?? ''}`));
    expect(imports).toEqual([]);
  });

  it('keeps one shadcn primitive per file, each marked with its data-slot', () => {
    const primitives = uiFiles.filter((f) => f.includes(join('components', 'ui')));
    expect(primitives.length).toBeGreaterThan(10);
    expect(primitives.filter((f) => !readFileSync(f, 'utf8').includes('data-slot=')).map((f) => relative(repo, f))).toEqual([]);
  });
});
