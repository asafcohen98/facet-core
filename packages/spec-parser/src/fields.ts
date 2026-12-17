// Fields and their display kinds. Pure: schema in, fields out.
import type { Schema } from './schema';
import type { Field, FieldKind } from './types';

const ACRONYMS = new Map([
  ['id', 'ID'], ['ip', 'IP'], ['ips', 'IPs'], ['url', 'URL'], ['uri', 'URI'], ['os', 'OS'], ['cve', 'CVE'],
  ['cvss', 'CVSS'], ['cwe', 'CWE'], ['api', 'API'], ['mfa', 'MFA'], ['sso', 'SSO'], ['ttl', 'TTL'], ['mitre', 'MITRE'],
  ['epss', 'EPSS'], ['sla', 'SLA'], ['dns', 'DNS'], ['mac', 'MAC'], ['uuid', 'UUID'], ['otp', 'OTP'], ['ldap', 'LDAP'],
  ['saml', 'SAML'], ['http', 'HTTP'], ['https', 'HTTPS'], ['json', 'JSON'], ['html', 'HTML'], ['xml', 'XML'], ['sql', 'SQL'], ['oidc', 'OIDC'], ['jwt', 'JWT'], ['kev', 'KEV'], ['sca', 'SCA'],
]);

/** `risk_score` → "Risk score", `lastKeepAlive` → "Last keep alive", `os.name` → "OS name". */
export function humanize(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s._\-/]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.toLowerCase());
  if (words.length === 0) return name;
  return words
    .map((w, i) => ACRONYMS.get(w) ?? (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

const IRREGULAR: Record<string, string> = {
  vulnerabilities: 'vulnerability', policies: 'policy', identities: 'identity', entries: 'entry',
  people: 'person', statuses: 'status', aliases: 'alias', analyses: 'analysis', indices: 'index',
  addresses: 'address', processes: 'process', children: 'child',
};

export function singularize(word: string): string {
  const lower = word.toLowerCase();
  const irregular = IRREGULAR[lower];
  const keepCase = (s: string): string => (word.charAt(0) === word.charAt(0).toUpperCase() ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  if (irregular !== undefined) return keepCase(irregular);
  if (/(ss|us|is)$/.test(lower)) return word;
  if (/ies$/.test(lower)) return `${word.slice(0, -3)}y`;
  if (/(xes|ches|shes|sses)$/.test(lower)) return word.slice(0, -2);
  if (/s$/.test(lower)) return word.slice(0, -1);
  return word;
}

const IP_NAME = /(^|[._])(ip|ip_?address|ipv4|ipv6|register_?ip|remote_?ip|source_?ip|dest(ination)?_?ip|client_?ip)$/i;

export function fieldKind(name: string, s: Schema): FieldKind {
  const leaf = name.split('.').pop() ?? name;
  if (s.enum !== undefined && s.enum.length > 0 && s.type !== 'boolean') return 'badge';
  switch (s.type) {
    case 'boolean':
      return 'boolean';
    case 'array':
      return s.items?.type === 'object' || s.items?.properties !== undefined ? 'object' : 'list';
    case 'object':
      return 'object';
    case 'integer':
    case 'number':
      if (s.minimum === 0 && s.maximum === 100) return 'meter';
      if (/^(id|.*_id|.*Id)$/.test(leaf)) return 'id';
      if (s.format === 'date-time' || s.format === 'unix-time' || s.format === 'timestamp') return 'time';
      return 'number';
    default:
      break;
  }
  switch (s.format) {
    case 'date-time':
      return 'time';
    case 'date':
      return 'date';
    case 'ipv4':
    case 'ipv6':
    case 'ip':
    case 'ip-address':
      return 'ip';
    case 'email':
    case 'idn-email':
      return 'email';
    case 'uri':
    case 'url':
    case 'iri':
      return 'url';
    case 'uuid':
      return 'id';
    default:
      break;
  }
  if (IP_NAME.test(name)) return 'ip';
  if (/^(e_?mail|email_?address)$/i.test(leaf)) return 'email';
  if (/^(id|uuid)$/i.test(leaf) || /(_id|Id)$/.test(leaf)) return 'id';
  return 'text';
}

export interface FlattenOptions {
  /** How deep nested objects are flattened into dot paths (`os.name`). */
  readonly depth: number;
}

/** Turns an object schema into display fields, flattening nested objects into dot paths. */
export function flattenFields(s: Schema, opts: FlattenOptions = { depth: 2 }, prefix = '', parentRequired = true): Field[] {
  if (s.properties === undefined) return [];
  const out: Field[] = [];
  for (const [name, prop] of Object.entries(s.properties)) {
    const path = prefix === '' ? name : `${prefix}.${name}`;
    const required = parentRequired && s.required.includes(name);
    const nested = prop.type === 'object' && prop.properties !== undefined && !prop.circular;
    if (nested && opts.depth > 1) {
      out.push(...flattenFields(prop, { depth: opts.depth - 1 }, path, required));
      continue;
    }
    out.push(toField(path, prop, required));
  }
  return out;
}

export function toField(path: string, prop: Schema, required: boolean): Field {
  const leaf = path.split('.').pop() ?? path;
  const label = prop.title ?? humanize(path.includes('.') ? path : leaf);
  return {
    path,
    label,
    kind: fieldKind(path, prop),
    type: prop.type ?? 'unknown',
    ...(prop.format === undefined ? {} : { format: prop.format }),
    ...(prop.enum === undefined ? {} : { enum: prop.enum }),
    nullable: prop.nullable,
    required,
    ...(prop.description === undefined ? {} : { description: prop.description }),
    ...(prop.minimum === undefined ? {} : { minimum: prop.minimum }),
    ...(prop.maximum === undefined ? {} : { maximum: prop.maximum }),
    sensitive: prop.writeOnly || prop.format === 'password' || /(password|secret|token|api_?key|private_?key|credential)s?$/i.test(leaf),
  };
}
