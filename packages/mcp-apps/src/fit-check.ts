// Does a company's component fit inside an AI agent? MCP hosts such as Claude show an MCP App in a frame as
// wide as the chat column (narrower on a phone), with the host's light or dark theme and no network. This
// module holds the parts of the check that need no browser: what to look for in the page itself, the frames
// to try, and how to judge what a browser measured in each of them. scripts/fit-check.ts drives the browser.

export type FitLevel = 'fail' | 'warn';
export interface FitFinding {
  readonly level: FitLevel;
  /** Where it showed: a profile and state, or "page" for the file itself. */
  readonly where: string;
  readonly message: string;
}

export interface FitProfile {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly theme: 'light' | 'dark';
  readonly platform: 'desktop' | 'mobile';
  readonly touch: boolean;
  /** Height above which a host is likely to cut the frame or make it scroll. */
  readonly maxHeight: number;
}

/** The frames to try: a desktop chat column in both themes, and a phone. */
export const FIT_PROFILES: readonly FitProfile[] = [
  { id: 'desktop-light', label: 'Desktop, light', width: 720, theme: 'light', platform: 'desktop', touch: false, maxHeight: 640 },
  { id: 'desktop-dark', label: 'Desktop, dark', width: 720, theme: 'dark', platform: 'desktop', touch: false, maxHeight: 640 },
  { id: 'phone', label: 'Phone', width: 360, theme: 'light', platform: 'mobile', touch: true, maxHeight: 560 },
];

/** Cordon's MCP server refuses company pages above this size. */
export const MAX_APP_BYTES = 2 * 1024 * 1024;

/** The CSP a host applies to an app with no network domains, as the check emulates it. */
export const HOST_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/** Puts the host's CSP into the page, as the first thing in its head. */
export function withHostCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${HOST_CSP}">`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => `${h}${meta}`) : `${meta}${html}`;
}

/** What the page file itself shows, before it runs. */
export function checkPageFile(html: string): FitFinding[] {
  const out: FitFinding[] = [];
  const bytes = new TextEncoder().encode(html).byteLength;
  const kib = Math.round(bytes / 1024);
  if (bytes > MAX_APP_BYTES) out.push({ level: 'fail', where: 'page', message: `The page is ${String(kib)} KiB; Cordon serves company pages up to ${String(MAX_APP_BYTES / 1024)} KiB.` });
  else if (bytes > MAX_APP_BYTES / 2) out.push({ level: 'warn', where: 'page', message: `The page is ${String(kib)} KiB, more than half the ${String(MAX_APP_BYTES / 1024)} KiB limit.` });
  const external = [...html.matchAll(/<(script|link|img|iframe|source|video|audio)\b[^>]*\b(?:src|href)\s*=\s*["']?(https?:)?\/\/[^"'\s>]+/gi)].map((m) => m[1]?.toLowerCase());
  if (external.length > 0) out.push({ level: 'fail', where: 'page', message: `It loads ${String(external.length)} file(s) from the network (${[...new Set(external)].join(', ')}). Hosts block that: put scripts, styles, fonts and images inside the page.` });
  if (/url\(\s*["']?(https?:)?\/\//i.test(html) || /@import\s+["']?(https?:)?\/\//i.test(html)) out.push({ level: 'fail', where: 'page', message: 'Its styles load fonts or images from the network. Hosts block that: inline them as data URLs.' });
  if (!/<meta[^>]+name\s*=\s*["']?viewport/i.test(html)) out.push({ level: 'warn', where: 'page', message: 'It has no viewport meta tag, so phones may draw it zoomed out.' });
  return out;
}

/** What the browser measured inside the frame (see MEASURE_SCRIPT). */
export interface FitMeasure {
  readonly width: number;
  readonly scrollWidth: number;
  readonly height: number;
  readonly text: number;
  readonly scrollers: readonly { el: string; hidden: number }[];
  readonly sticking: readonly { el: string; right: number }[];
  readonly fixed: readonly string[];
  readonly targets: readonly { el: string; w: number; h: number }[];
  readonly panel: { el: string; luminance: number; coverage: number } | null;
  readonly pageBackground: number | null;
}

/** What happened around the frame while it ran. */
export interface FitRun {
  readonly toolCalls: readonly string[];
  /** Calls made without the open view's key (Cordon refuses those). */
  readonly withoutView?: readonly string[] | undefined;
  readonly blocked: readonly string[];
  readonly errors: readonly string[];
}

const MIN_TARGET = 32;

/** Turns one measurement into findings. `where` names the profile and state, such as "Phone, shown". */
export function judgeFit(profile: FitProfile, where: string, m: FitMeasure, run?: FitRun): FitFinding[] {
  const out: FitFinding[] = [];
  const add = (level: FitLevel, message: string) => out.push({ level, where, message });
  if (run !== undefined && !run.toolCalls.includes('facet_payload')) add('fail', 'It never asked Cordon for its data. Create the client with createMcpAppClient(app) and call app.connect().');
  const noKey = [...new Set(run?.withoutView ?? [])];
  if (noKey.length > 0) add('fail', `${noKey.join(', ')} went without the open view's key, so Cordon will refuse ${noKey.length === 1 ? 'it' : 'them'}. Use createMcpAppClient(app), or pass the key from the tool result's _meta["cordon/view"] as \`view\`.`);
  if (m.text < 5) add('fail', 'Nothing readable showed.');
  if (m.scrollWidth > m.width + 1) {
    const who = m.sticking.map((s) => s.el).slice(0, 3).join(', ');
    add('fail', `The page is ${String(m.scrollWidth - m.width)} px wider than the ${String(m.width)} px frame, so the whole view scrolls sideways${who === '' ? '' : ` (widest: ${who})`}.`);
  }
  for (const s of m.scrollers) add('warn', `${s.el} scrolls sideways inside the frame, hiding ${String(s.hidden)} px. In a narrow frame, show fewer columns (useCordonLayout().compact).`);
  if (m.fixed.length > 0) add('warn', `${m.fixed.join(', ')} ${m.fixed.length === 1 ? 'uses' : 'use'} fixed position. The frame is only as tall as its content, so dialogs and menus placed this way get cut off; show them inline.`);
  if (m.height > profile.maxHeight) add('warn', `It is ${String(m.height)} px tall. Hosts may cut it or make it scroll above about ${String(profile.maxHeight)} px; show fewer rows or page them.`);
  if (profile.touch) {
    const small = m.targets.filter((t) => t.h < MIN_TARGET || t.w < MIN_TARGET);
    if (small.length > 0) add('warn', `${String(small.length)} control(s) are smaller than ${String(MIN_TARGET)} px to tap, such as ${small[0]?.el ?? ''} (${String(small[0]?.w ?? 0)}x${String(small[0]?.h ?? 0)}).`);
  }
  if (profile.theme === 'dark') {
    if (m.pageBackground !== null) add('warn', 'The page paints its own background. Leave html and body transparent so the host\'s shows through.');
    if (m.panel !== null && m.panel.luminance > 0.85 && m.panel.coverage > 0.5) add('warn', `${m.panel.el} stays bright in dark mode. Use the host theme (useCordonLayout().theme) for a dark surface.`);
  }
  if (run !== undefined) {
    for (const b of run.blocked) add('fail', `It tried to reach the network, which hosts block: ${b}`);
    for (const e of run.errors.slice(0, 3)) add('warn', `Console error: ${e}`);
  }
  return out;
}

/** Runs inside the frame. A plain string, so no build step can change it. */
export const MEASURE_SCRIPT = `(() => {
  const de = document.documentElement;
  const W = de.clientWidth;
  const desc = (el) => {
    const id = el.getAttribute('data-testid');
    if (id) return el.tagName.toLowerCase() + '[data-testid=' + id + ']';
    if (el.id) return el.tagName.toLowerCase() + '#' + el.id;
    const c = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + (c ? '.' + c : '');
  };
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const clips = (cs) => ['auto', 'scroll', 'hidden', 'clip'].includes(cs.overflowX);
  const inClip = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (clips(getComputedStyle(p))) return true; return false; };
  const all = [...document.body.querySelectorAll('*')];
  const scrollers = all.filter((el) => { const cs = getComputedStyle(el); return (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1; }).map((el) => ({ el: desc(el), hidden: el.scrollWidth - el.clientWidth }));
  const sticking = all.filter((el) => visible(el) && el.getBoundingClientRect().right > W + 1 && !inClip(el)).slice(0, 5).map((el) => ({ el: desc(el), right: Math.round(el.getBoundingClientRect().right) }));
  const fixed = all.filter((el) => visible(el) && getComputedStyle(el).position === 'fixed').slice(0, 5).map(desc);
  const targets = [...document.querySelectorAll('button, a[href], input, select, textarea, [role=button]')].filter(visible).map((el) => { const r = el.getBoundingClientRect(); return { el: desc(el), w: Math.round(r.width), h: Math.round(r.height) }; });
  const lum = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c); if (!m) return null; const v = m[1].split(/[\\s,/]+/).filter(Boolean).map(Number); const a = v.length > 3 ? v[3] : 1; if (a === 0) return null; return (0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]) / 255; };
  let panel = null; let area = 0;
  const H = Math.max(1, de.scrollHeight);
  for (const el of all) {
    if (!visible(el)) continue;
    const l = lum(getComputedStyle(el).backgroundColor);
    if (l === null) continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height > area) { area = r.width * r.height; panel = { el: desc(el), luminance: Math.round(l * 100) / 100, coverage: Math.round((area / (W * H)) * 100) / 100 }; }
  }
  const bodyBg = lum(getComputedStyle(document.body).backgroundColor);
  const pageBackground = bodyBg !== null ? bodyBg : lum(getComputedStyle(de).backgroundColor);
  return { width: W, scrollWidth: de.scrollWidth, height: de.scrollHeight, text: (document.body.innerText || '').trim().length, scrollers, sticking, fixed, targets, panel, pageBackground };
})()`;

/** The report a person reads. */
export function fitReport(title: string, findings: readonly FitFinding[], shots: readonly { label: string; file: string }[]): string {
  const fails = findings.filter((f) => f.level === 'fail');
  const warns = findings.filter((f) => f.level === 'warn');
  const head = fails.length > 0 ? `${String(fails.length)} problem(s) will break it inside an agent` : warns.length > 0 ? `It fits, with ${String(warns.length)} thing(s) to improve` : 'It fits in every frame tried';
  const lines = [`# ${title}: ${head}`, ''];
  for (const [label, list] of [['Problems', fails], ['To improve', warns]] as const) {
    if (list.length === 0) continue;
    lines.push(`## ${label}`, '');
    for (const f of list) lines.push(`- **${f.where}:** ${f.message}`);
    lines.push('');
  }
  if (shots.length > 0) {
    lines.push('## Screens', '');
    for (const s of shots) lines.push(`- ${s.label}: ${s.file}`);
    lines.push('');
  }
  return lines.join('\n');
}
