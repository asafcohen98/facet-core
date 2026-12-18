// Text helpers for stage-1 heuristics: tokenising names and descriptions, a small generic vocabulary,
// and similarity. Pure functions; no model, no data.

/** Multi-word phrases folded to one token before splitting. */
const PHRASES: readonly [RegExp, string][] = [
  [/\boperating[\s-]+systems?\b/g, ' os '],
  [/\b(?:checked|check|checks)[\s-]*in\b/g, ' seen '],
  [/\bkeep[\s-]*alive\b/g, ' seen '],
  [/\breported\s+in\b/g, ' seen '],
  [/\bip\s*v?[46]\b/g, ' ip '],
];

/** Compound words split into their parts. */
const COMPOUNDS: Readonly<Record<string, readonly string[]>> = {
  hostname: ['host', 'name'],
  username: ['user', 'name'],
  displayname: ['display', 'name'],
  filename: ['file', 'name'],
  timestamp: ['time'],
  ipv4: ['ip'],
  ipv6: ['ip'],
};

/**
 * Generic synonym groups (UI words ↔ API words). Deliberately small and domain-generic; a vendor can
 * extend it. Each word maps to its group's canonical token.
 */
const SYNONYMS: readonly (readonly string[])[] = [
  ['id', 'key', 'identifier', 'uid', 'uuid', 'guid'],
  ['host', 'device', 'asset', 'machine', 'endpoint', 'computer', 'server'],
  ['os', 'platform'],
  ['owner', 'assignee', 'responsible', 'assigned'],
  ['title', 'heading', 'headline', 'subject'],
  ['description', 'summary', 'details', 'detail', 'body'],
  ['severity', 'level', 'priority', 'urgency', 'urgent', 'sev'],
  ['created', 'raised', 'detected'],
  ['time', 'at', 'date', 'when'],
  ['seen', 'heartbeat', 'checkin'],
  ['status', 'state'],
  ['technique', 'mitre'],
  ['ip', 'address'],
];

const CANON = new Map<string, string>();
for (const group of SYNONYMS) for (const w of group) CANON.set(stem(w), stem(group[0] as string));

const STOP = new Set(
  'a an the of to in on for and or by is are was be been it its this that these those with as at from e g eg i ie not no only so than then there when which who whom whose while all any each every one can may must should will would if once still per via out over under into onto set sets show shows shown use used using'.split(' '),
);
// "at" and "when" are stop words in prose but meaningful in names (`raisedAt`): names skip the stop list.

export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('es') && /(?:ss|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  return w;
}

function words(text: string): string[] {
  let t = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase();
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  const out: string[] = [];
  for (const raw of t.split(/[^a-z0-9]+/)) {
    if (!raw) continue;
    out.push(...(COMPOUNDS[raw] ?? [raw]));
  }
  return out;
}

export interface TokenOptions {
  /** Fold synonyms to their canonical token. */
  readonly synonyms?: boolean;
  /** Drop prose stop words (descriptions). */
  readonly prose?: boolean;
}

export function tokens(text: string, opts: TokenOptions = {}): string[] {
  const out: string[] = [];
  for (const w of words(text)) {
    if (opts.prose && STOP.has(w)) continue;
    const s = stem(w);
    out.push(opts.synonyms === false ? s : (CANON.get(s) ?? s));
  }
  return out;
}

/** Dice coefficient over token sets. */
export function dice(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let both = 0;
  for (const t of sa) if (sb.has(t)) both++;
  return (2 * both) / (sa.size + sb.size);
}

/** Inverse document frequency over a small corpus of token bags. */
export function idf(corpus: readonly (readonly string[])[]): (t: string) => number {
  const df = new Map<string, number>();
  for (const doc of corpus) for (const t of new Set(doc)) df.set(t, (df.get(t) ?? 0) + 1);
  const n = corpus.length;
  return (t) => Math.log(1 + n / (1 + (df.get(t) ?? 0)));
}

/** IDF-weighted cosine similarity between two token bags. */
export function weightedCosine(a: readonly string[], b: readonly string[], weight: (t: string) => number): number {
  const va = bag(a, weight);
  const vb = bag(b, weight);
  let dot = 0;
  for (const [t, x] of va) dot += x * (vb.get(t) ?? 0);
  const na = Math.hypot(...va.values());
  const nb = Math.hypot(...vb.values());
  return na === 0 || nb === 0 ? 0 : dot / (na * nb);
}

function bag(ts: readonly string[], weight: (t: string) => number): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of new Set(ts)) m.set(t, weight(t));
  return m;
}
