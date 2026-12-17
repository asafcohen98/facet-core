// Reads W3C Design Tokens (DTCG) JSON: groups, inherited `$type`, `{alias.references}`.
// Accepts both the string forms most tools write ("#3b5bdb", "6px") and the object forms of the
// 2025.10 spec ({ colorSpace, components, hex }, { value, unit }).

export class TokenError extends Error {
  override readonly name = 'TokenError';
}

export interface FlatToken {
  readonly path: string;
  readonly type: string;
  readonly value: unknown;
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Flattens a DTCG document into `path → token`, resolving aliases. */
export function flatten(doc: unknown): Map<string, FlatToken> {
  if (!isObj(doc)) throw new TokenError('A token file must be a JSON object.');
  const raw = new Map<string, { type: string | undefined; value: unknown }>();
  const walk = (node: Raw, path: string[], inheritedType: string | undefined): void => {
    const type = typeof node['$type'] === 'string' ? node['$type'] : inheritedType;
    if ('$value' in node) {
      raw.set(path.join('.'), { type, value: node['$value'] });
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith('$')) continue;
      if (!isObj(v)) throw new TokenError(`"${[...path, k].join('.')}" must be a group or a token with "$value".`);
      walk(v, [...path, k], type);
    }
  };
  walk(doc, [], undefined);

  const resolved = new Map<string, FlatToken>();
  const resolve = (path: string, stack: string[]): FlatToken => {
    const done = resolved.get(path);
    if (done !== undefined) return done;
    const t = raw.get(path);
    if (t === undefined) throw new TokenError(`Unknown token "{${path}}"${stack.length > 0 ? ` (referenced by ${stack[stack.length - 1] ?? ''})` : ''}.`);
    if (stack.includes(path)) throw new TokenError(`Circular token reference: ${[...stack, path].join(' → ')}.`);
    let value = t.value;
    let type = t.type;
    const alias = typeof value === 'string' ? /^\{([^}]+)\}$/.exec(value)?.[1] : undefined;
    if (alias !== undefined) {
      const target = resolve(alias, [...stack, path]);
      value = target.value;
      type ??= target.type;
    }
    if (type === undefined) throw new TokenError(`Token "${path}" has no $type (set it on the token or its group).`);
    const token = { path, type, value };
    resolved.set(path, token);
    return token;
  };
  for (const path of raw.keys()) resolve(path, []);
  return resolved;
}

export function colorValue(t: FlatToken): string {
  if (t.type !== 'color') throw new TokenError(`"${t.path}" must be a color, not ${t.type}.`);
  const v = t.value;
  const hex = typeof v === 'string' ? v : isObj(v) && typeof v['hex'] === 'string' ? v['hex'] : undefined;
  if (hex === undefined || !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) {
    throw new TokenError(`"${t.path}" must be a hex colour such as #3b5bdb (got ${JSON.stringify(v)}).`);
  }
  return hex.toLowerCase();
}

/** Dimension in px. rem is converted at 16 px. */
export function dimensionPx(t: FlatToken): number {
  if (t.type !== 'dimension') throw new TokenError(`"${t.path}" must be a dimension, not ${t.type}.`);
  const v = t.value;
  let n: number | undefined;
  let unit: string | undefined;
  if (typeof v === 'string') {
    const m = /^(-?\d+(?:\.\d+)?)(px|rem)$/.exec(v.trim());
    n = m?.[1] === undefined ? undefined : Number(m[1]);
    unit = m?.[2];
  } else if (isObj(v) && typeof v['value'] === 'number' && typeof v['unit'] === 'string') {
    n = v['value'];
    unit = v['unit'];
  }
  if (n === undefined || (unit !== 'px' && unit !== 'rem')) {
    throw new TokenError(`"${t.path}" must be a dimension in px or rem (got ${JSON.stringify(v)}).`);
  }
  return unit === 'rem' ? n * 16 : n;
}

export function fontFamilyValue(t: FlatToken): string {
  if (t.type !== 'fontFamily') throw new TokenError(`"${t.path}" must be a fontFamily, not ${t.type}.`);
  const list = Array.isArray(t.value) ? t.value : [t.value];
  if (!list.every((f): f is string => typeof f === 'string' && f.length > 0)) throw new TokenError(`"${t.path}" must be a font name or a list of names.`);
  // Quote names with spaces; refuse characters that could break out of a CSS declaration.
  return list
    .map((f) => {
      if (/[;{}<>"\\]/.test(f)) throw new TokenError(`"${t.path}" has an unsafe font name: ${f}`);
      return /\s/.test(f) ? `'${f}'` : f;
    })
    .join(', ');
}

export function numberValue(t: FlatToken): number {
  if (t.type !== 'number' || typeof t.value !== 'number' || !Number.isFinite(t.value)) {
    throw new TokenError(`"${t.path}" must be a number.`);
  }
  return t.value;
}
