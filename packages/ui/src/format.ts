// Pure display helpers for the element kit. Everything returns plain strings or tokens of meaning
// ("danger"), never markup: API data is rendered as text (principle 5).
import type { Field, Resource } from '@facet/spec-parser';

export type Tone = 'danger' | 'warning' | 'success' | 'info' | 'gray';

/** Reads `os.name` from a record. Own properties only: `constructor` or `__proto__` read nothing. */
export function getPath(record: unknown, path: string): unknown {
  let cur: unknown = record;
  for (const key of path.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur) || !Object.hasOwn(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Records at `itemsPath` in a list response (`['data']`, `['data', 'affected_items']`, or the root array). */
export function itemsAt(body: unknown, itemsPath: readonly string[]): Record<string, unknown>[] {
  const value = itemsPath.length === 0 ? body : getPath(body, itemsPath.join('.'));
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v));
}

const TONES: readonly [Tone, readonly string[]][] = [
  ['danger', ['critical', 'crit', 'high', 'sev1', 'error', 'failed', 'failure', 'isolated', 'contained', 'disconnected', 'blocked', 'denied', 'deny', 'revoked', 'compromised', 'malicious', 'exploited']],
  ['warning', ['medium', 'moderate', 'sev2', 'warning', 'warn', 'pending', 'approval', 'never_connected', 'in_progress', 'investigating', 'degraded', 'stale', 'expiring', 'outdated']],
  ['success', ['low', 'sev3', 'ok', 'online', 'active', 'resolved', 'closed', 'fixed', 'mitigated', 'healthy', 'success', 'succeeded', 'allowed', 'allow', 'enabled', 'compliant', 'verified']],
  ['info', ['info', 'informational', 'sev4', 'new', 'open', 'queued']],
];

/** Colour meaning for an enum value. The label stays the value itself; only the tone is inferred. */
export function badgeTone(value: unknown): Tone {
  if (typeof value !== 'string') return 'gray';
  const v = value.toLowerCase().replace(/[\s-]+/g, '_');
  for (const [tone, words] of TONES) if (words.includes(v)) return tone;
  return 'gray';
}

/** 0-100 scores: higher is worse for risk-like numbers. */
export function meterTone(value: number): Tone {
  if (value >= 70) return 'danger';
  if (value >= 40) return 'warning';
  return 'success';
}

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
];

export function relativeTime(iso: string, now: number, locale = 'en'): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = Math.round((t - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  for (const [unit, seconds] of UNITS) {
    if (Math.abs(diff) >= seconds || unit === 'second') return rtf.format(Math.round(diff / seconds), unit);
  }
  return iso;
}

export function absoluteTime(iso: string, locale = 'en', timeZone = 'UTC'): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(t);
}

export function formatNumber(n: number, locale = 'en'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
}

/** Plain-text rendering of any value, for table cells, copy and accessibility labels. */
export function toText(field: Pick<Field, 'kind' | 'sensitive'>, value: unknown, now = Date.now()): string {
  if (value === null || value === undefined || value === '') return '—';
  if (field.sensitive) return '••••••';
  switch (field.kind) {
    case 'time':
      return typeof value === 'string' ? relativeTime(value, now) : String(value);
    case 'date':
      return typeof value === 'string' ? value : String(value);
    case 'number':
    case 'meter':
      return typeof value === 'number' ? formatNumber(value) : String(value);
    case 'boolean':
      return value === true ? 'Yes' : value === false ? 'No' : String(value);
    case 'list':
      return Array.isArray(value) ? value.map((v) => (typeof v === 'object' ? '…' : String(v))).join(', ') : String(value);
    case 'object':
      if (Array.isArray(value)) return `${String(value.length)} item${value.length === 1 ? '' : 's'}`;
      return typeof value === 'object' ? `${String(Object.keys(value).length)} fields` : String(value);
    default:
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

// A record's own name beats a reference to another record (an alert's `title` over its `hostname`).
const NAME_FIELDS = ['name', 'title', 'display_name', 'displayName', 'hostname', 'username', 'cve', 'summary', 'label'];

/** The field that names a record ("acme-ws-0142"), for card titles and row labels. */
export function titleField(fields: readonly Field[]): Field | undefined {
  for (const n of NAME_FIELDS) {
    const f = fields.find((x) => x.path === n);
    if (f !== undefined) return f;
  }
  return fields.find((f) => f.kind === 'text' && !f.path.includes('.') && !f.sensitive);
}

const KIND_RANK: Record<Field['kind'], number> = {
  badge: 1, meter: 2, time: 3, ip: 4, email: 5, text: 6, number: 7, date: 8, url: 9, boolean: 10, list: 11, id: 12, object: 99,
};

/** Names that carry the meaning of a security record, whatever their spec type. */
const KEY_NAME = /(^|[._])(severity|status|state|priority|risk(_score)?|score|cvss(v?3_score)?|verdict|hostname|host|ip|os\.name|asset|owner|assignee)$/i;
/** Integration and bookkeeping fields: only when nothing better exists. */
const MINOR_NAME = /(^|[._])(jira\w*|sonarqube\w*|hash\w*|thread_id|numerical_severity|sla_\w+|last_reviewed\w*|last_status_update|updated|modified\w*|created_by|reporter|archive\w*|_links?)$/i;

/**
 * Columns for a table: the record's name first, then the most informative kinds, in spec order
 * within a kind. Objects, secrets and long free text (descriptions) are left for the detail view.
 */
export function pickColumns(fields: readonly Field[], max = 7): Field[] {
  const name = titleField(fields);
  const candidates = fields.filter(
    (f) =>
      f !== name &&
      f.kind !== 'object' &&
      !f.sensitive &&
      !/(^|\.)(description|details|notes?|body|message|raw|payload|evidence|remediation|mitigation|impact|references?)$/i.test(f.path) &&
      !(f.kind === 'id' && f.path === 'id'),
  );
  const scored = candidates
    .map((f, i) => ({ f, score: KIND_RANK[f.kind] * 100 + (f.required ? 0 : 50) + i - (KEY_NAME.test(f.path) ? 400 : 0) + (MINOR_NAME.test(f.path) ? 600 : 0) }))
    .sort((a, b) => a.score - b.score);
  // At most two timestamps: a row needs "when", not every audit date.
  let times = 0;
  const ranked = scored
    .filter(({ f }) => (f.kind === 'time' || f.kind === 'date' ? ++times <= 2 : true))
    .slice(0, name === undefined ? max : max - 1)
    .map((x) => x.f)
    // Keep the spec's own order among the chosen columns: it is how the vendor thinks of the record.
    .sort((a, b) => fields.indexOf(a) - fields.indexOf(b));
  return name === undefined ? ranked : [name, ...ranked];
}

export function recordId(resource: Resource, record: Record<string, unknown>, index: number): string {
  const v = resource.idField === undefined ? undefined : getPath(record, resource.idField);
  return typeof v === 'string' || typeof v === 'number' ? String(v) : `row-${String(index)}`;
}
