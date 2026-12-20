/**
 * Halvard Security API schemas: the single source of truth.
 * Fastify validates and serialises with them (inlined), and the OpenAPI document
 * references them under #/components/schemas (see openapi.ts).
 *
 * Kept to the JSON Schema subset shared by draft-07 (Fastify's Ajv) and
 * 2020-12 (OpenAPI 3.1): type, enum, format, pattern, min/max, allOf, nullable via type arrays.
 */

export type JsonSchema = Record<string, unknown>;

/** Reference to a named component schema. Resolved differently for Fastify and OpenAPI. */
export interface SchemaRef {
  $ref: SchemaName;
}

export const SCHEMA_NAMES = [
  'Host', 'HostDetail', 'HostPage', 'Alert', 'AlertPage', 'Vulnerability', 'VulnerabilityPage',
  'User', 'UserPage', 'IsolateHostRequest', 'ResolveAlertRequest', 'RevokeSessionsResult', 'Error',
] as const;
export type SchemaName = (typeof SCHEMA_NAMES)[number];

export const ref = (name: SchemaName): SchemaRef => ({ $ref: name });

export const HOST_STATUSES = ['online', 'isolated'] as const;
export const ALERT_SEVERITIES = ['critical', 'high', 'medium', 'low', 'informational'] as const;
export const ALERT_STATUSES = ['open', 'resolved'] as const;
export const VULN_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

export type HostStatus = (typeof HOST_STATUSES)[number];
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];
export type AlertStatus = (typeof ALERT_STATUSES)[number];
export type VulnSeverity = (typeof VULN_SEVERITIES)[number];

const id = (prefix: string, what: string): JsonSchema => ({
  type: 'string',
  pattern: `^${prefix}_[a-z0-9]+$`,
  description: `Stable identifier of the ${what}.`,
  examples: [`${prefix}_3f9a1c2b`],
});

const Host: JsonSchema = {
  type: 'object',
  description: 'A computer or server protected by the Halvard agent.',
  required: ['id', 'hostname', 'os', 'owner', 'risk_score', 'ip', 'status', 'last_seen', 'tags'],
  // No additionalProperties:false here: HostDetail extends Host with allOf, and a closed
  // base schema would reject every HostDetail. Responses are still serialised to the schema.
  properties: {
    id: id('hst', 'host'),
    hostname: { type: 'string', description: 'Short hostname reported by the Halvard agent.', examples: ['acme-ws-0142'] },
    os: { type: 'string', description: 'Operating system name and version.', examples: ['Windows 11 23H2'] },
    owner: {
      type: 'string',
      format: 'email',
      description: 'Email address of the person responsible for the host.',
      examples: ['dana.whitlock@acmebank.example'],
    },
    risk_score: {
      type: 'integer',
      minimum: 0,
      maximum: 100,
      description:
        'Halvard risk score from 0 (no known risk) to 100 (critical). Combines open alerts, unpatched vulnerabilities and exposure.',
    },
    ip: { type: 'string', format: 'ipv4', description: 'Primary IPv4 address of the host.' },
    status: {
      type: 'string',
      enum: [...HOST_STATUSES],
      description:
        'Network state. online: normal network access. isolated: network-contained by Halvard; only traffic to the Halvard cloud is allowed.',
    },
    last_seen: { type: 'string', format: 'date-time', description: 'Last time the agent reported in.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'Labels set by the customer, e.g. "pci" or "tier-0".' },
  },
};

const HostDetail: JsonSchema = {
  description: 'A host with agent details and its current alert count.',
  allOf: [
    ref('Host'),
    {
      type: 'object',
      required: ['agent_version', 'open_alert_count'],
      properties: {
        agent_version: { type: 'string', description: 'Version of the Halvard agent installed on the host.' },
        open_alert_count: { type: 'integer', minimum: 0, description: 'Number of alerts on this host that are still open.' },
      },
    },
  ],
};

const Alert: JsonSchema = {
  type: 'object',
  description: 'A detection raised by Halvard on a host.',
  required: ['id', 'severity', 'title', 'technique', 'hostname', 'created_at', 'description', 'status', 'resolved_at', 'resolution_note'],
  additionalProperties: false,
  properties: {
    id: id('alr', 'alert'),
    severity: { type: 'string', enum: [...ALERT_SEVERITIES], description: 'How urgently the alert needs attention.' },
    title: { type: 'string', description: 'One-line summary of what was detected.' },
    technique: {
      type: 'string',
      pattern: '^T[0-9]{4}(\\.[0-9]{3})?$',
      description: 'MITRE ATT&CK technique identifier.',
      examples: ['T1059.001'],
    },
    hostname: { type: 'string', description: 'Hostname of the host the alert was raised on.' },
    created_at: { type: 'string', format: 'date-time', description: 'When the alert was raised.' },
    description: {
      type: 'string',
      description: 'Details of the detection. May quote attacker-controlled content such as file names, commands or email text.',
    },
    status: { type: 'string', enum: [...ALERT_STATUSES], description: 'open: needs triage. resolved: closed by an analyst.' },
    resolved_at: { type: ['string', 'null'], format: 'date-time', description: 'When the alert was resolved, or null while open.' },
    resolution_note: { type: ['string', 'null'], description: 'Analyst note recorded when resolving, or null.' },
  },
};

const Vulnerability: JsonSchema = {
  type: 'object',
  description: 'A known vulnerability in a software package installed on a host.',
  required: ['id', 'cve', 'package', 'installed_version', 'severity', 'cvss', 'host', 'fix_version', 'published_at'],
  additionalProperties: false,
  properties: {
    id: id('vln', 'vulnerability finding'),
    cve: { type: 'string', pattern: '^CVE-[0-9]{4}-[0-9]{4,}$', description: 'CVE identifier.', examples: ['CVE-2024-3094'] },
    package: { type: 'string', description: 'Affected software package.' },
    installed_version: { type: 'string', description: 'Version installed on the host.' },
    severity: { type: 'string', enum: [...VULN_SEVERITIES], description: 'Severity rating of the vulnerability.' },
    cvss: { type: 'number', minimum: 0, maximum: 10, description: 'CVSS v3.1 base score.' },
    host: { type: 'string', description: 'Hostname of the affected host.' },
    fix_version: { type: ['string', 'null'], description: 'First version that fixes the vulnerability, or null if no fix exists yet.' },
    published_at: { type: 'string', format: 'date', description: 'Date the CVE was published.' },
  },
};

const User: JsonSchema = {
  type: 'object',
  description: 'A person in the customer organisation whose sign-ins Halvard monitors.',
  required: ['id', 'username', 'email', 'display_name', 'department', 'active_sessions', 'last_login'],
  additionalProperties: false,
  properties: {
    id: id('usr', 'user'),
    username: { type: 'string', description: 'Directory username.' },
    email: { type: 'string', format: 'email', description: 'Work email address.' },
    display_name: { type: 'string', description: 'Full name as shown in the directory.' },
    department: { type: 'string', description: 'Department the user belongs to.' },
    active_sessions: { type: 'integer', minimum: 0, description: 'Number of sign-in sessions currently active.' },
    last_login: { type: 'string', format: 'date-time', description: 'Last successful sign-in.' },
  },
};

const page = (item: SchemaName, what: string): JsonSchema => ({
  type: 'object',
  description: `A page of ${what}.`,
  required: ['data', 'next_cursor'],
  additionalProperties: false,
  properties: {
    data: { type: 'array', items: ref(item) },
    next_cursor: {
      type: ['string', 'null'],
      description: 'Pass as `cursor` to fetch the next page; null on the last page.',
    },
  },
});

const ErrorBody: JsonSchema = {
  type: 'object',
  required: ['error'],
  additionalProperties: false,
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      additionalProperties: false,
      properties: {
        code: {
          type: 'string',
          enum: ['bad_request', 'unauthorized', 'not_found', 'conflict', 'rate_limited', 'internal'],
        },
        message: { type: 'string' },
      },
    },
  },
};

const IsolateHostRequest: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reason: { type: 'string', maxLength: 500, description: 'Why the host is being isolated. Recorded in the Halvard activity log.' },
  },
};

const ResolveAlertRequest: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    resolution_note: { type: 'string', maxLength: 2000, description: 'What the analyst found and did.' },
  },
};

const RevokeSessionsResult: JsonSchema = {
  type: 'object',
  required: ['user_id', 'revoked_sessions', 'revoked_at'],
  additionalProperties: false,
  properties: {
    user_id: id('usr', 'user'),
    revoked_sessions: { type: 'integer', minimum: 0, description: 'How many sessions were ended.' },
    revoked_at: { type: 'string', format: 'date-time' },
  },
};

export const schemas: Record<SchemaName, JsonSchema> = {
  Host,
  HostDetail,
  HostPage: page('Host', 'hosts'),
  Alert,
  AlertPage: page('Alert', 'alerts'),
  Vulnerability,
  VulnerabilityPage: page('Vulnerability', 'vulnerabilities'),
  User,
  UserPage: page('User', 'users'),
  IsolateHostRequest,
  ResolveAlertRequest,
  RevokeSessionsResult,
  Error: ErrorBody,
};

/** Replaces every { $ref: Name } with a deep copy of the named schema (for Fastify). */
export function inline(schema: unknown, table: Readonly<Record<SchemaName, JsonSchema>> = schemas): unknown {
  if (Array.isArray(schema)) return schema.map((x) => inline(x, table));
  if (schema && typeof schema === 'object') {
    const obj = schema as Record<string, unknown>;
    if (typeof obj.$ref === 'string' && Object.hasOwn(table, obj.$ref)) {
      return inline(table[obj.$ref as SchemaName], table);
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, inline(v, table)]));
  }
  return schema;
}

/** Rewrites { $ref: Name } to OpenAPI component references. */
export function toComponentRefs(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toComponentRefs);
  if (schema && typeof schema === 'object') {
    const obj = schema as Record<string, unknown>;
    if (typeof obj.$ref === 'string' && obj.$ref in schemas) {
      return { $ref: `#/components/schemas/${obj.$ref}` };
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, toComponentRefs(v)]));
  }
  return schema;
}
