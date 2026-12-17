/**
 * Halvard API operations. Each entry is used twice: registered as a Fastify route
 * (schemas inlined) and rendered into the OpenAPI document (schemas as $refs).
 */
import type { FastifyRequest } from 'fastify';
import { ALERT_SEVERITIES, ALERT_STATUSES, HOST_STATUSES, VULN_SEVERITIES, ref, type JsonSchema, type SchemaRef } from './schemas';
import { BadCursorError, MAX_LIMIT, type ActionResult, type HalvardStore } from './store';

export interface Ctx {
  store: HalvardStore;
  orgId: string;
}

type Req = FastifyRequest<{ Params: Record<string, string>; Querystring: Record<string, unknown>; Body: Record<string, unknown> | undefined }>;

export interface ParamDef {
  name: string;
  in: 'path' | 'query';
  description: string;
  required?: boolean;
  schema: JsonSchema;
}

export interface OperationDef {
  method: 'GET' | 'POST';
  /** Fastify-style path, e.g. /hosts/:id */
  path: string;
  operationId: string;
  tag: 'Hosts' | 'Alerts' | 'Vulnerabilities' | 'Users';
  summary: string;
  description: string;
  params: ParamDef[];
  body?: { schema: SchemaRef; description: string };
  ok: { status: 200; schema: SchemaRef; description: string };
  /** Error statuses this operation can return besides 400/401/429. */
  errors: (404 | 409)[];
  handler: (req: Req, ctx: Ctx) => unknown;
}

// ---------- parameter helpers ----------

const idParam = (what: string): ParamDef => ({
  name: 'id',
  in: 'path',
  required: true,
  description: `Identifier of the ${what}.`,
  schema: { type: 'string', pattern: '^[a-z]{3}_[a-z0-9]+$', maxLength: 64 },
});

const pageParams: ParamDef[] = [
  { name: 'limit', in: 'query', description: `Maximum items per page (1-${MAX_LIMIT}).`, schema: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: 50 } },
  { name: 'cursor', in: 'query', description: 'Opaque cursor from the previous page.', schema: { type: 'string', maxLength: 256 } },
];

const enumParam = (name: string, values: readonly string[], description: string): ParamDef => ({
  name,
  in: 'query',
  description,
  schema: { type: 'string', enum: [...values] },
});

/** Converts a store result to a response, mapping failures to API errors. */
export class ApiError extends Error {
  constructor(
    readonly statusCode: 400 | 401 | 404 | 409 | 429,
    readonly code: 'bad_request' | 'unauthorized' | 'not_found' | 'conflict' | 'rate_limited',
    message: string,
  ) {
    super(message);
  }
}

function found<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new ApiError(404, 'not_found', `${what} not found`);
  return value;
}

function unwrap<T>(r: ActionResult<T>): T {
  if (r.ok) return r.value;
  throw r.code === 'not_found' ? new ApiError(404, 'not_found', r.message) : new ApiError(409, 'conflict', r.message);
}

function page<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof BadCursorError) throw new ApiError(400, 'bad_request', e.message);
    throw e;
  }
}

/** The :id path param. Fastify's schema already validated it; this keeps the type honest. */
function pathId(req: Req): string {
  const id = req.params.id;
  if (!id) throw new ApiError(400, 'bad_request', 'missing id');
  return id;
}

const q = (req: Req) => req.query as Record<string, never>;

// ---------- operations ----------

export const operations: OperationDef[] = [
  // Hosts
  {
    method: 'GET',
    path: '/hosts',
    operationId: 'listHosts',
    tag: 'Hosts',
    summary: 'List hosts',
    description: 'Lists every host running the Halvard agent in your organisation, ordered by hostname.',
    params: [
      enumParam('status', HOST_STATUSES, 'Only hosts in this network state.'),
      { name: 'min_risk', in: 'query', description: 'Only hosts with at least this risk score.', schema: { type: 'integer', minimum: 0, maximum: 100 } },
      ...pageParams,
    ],
    ok: { status: 200, schema: ref('HostPage'), description: 'A page of hosts.' },
    errors: [],
    handler: (req, { store, orgId }) => page(() => store.listHosts(orgId, q(req))),
  },
  {
    method: 'GET',
    path: '/hosts/:id',
    operationId: 'getHost',
    tag: 'Hosts',
    summary: 'Get a host',
    description: 'Returns one host with its agent version, tags and number of open alerts.',
    params: [idParam('host')],
    ok: { status: 200, schema: ref('HostDetail'), description: 'The host.' },
    errors: [404],
    handler: (req, { store, orgId }) => found(store.getHost(orgId, pathId(req)), 'host'),
  },
  {
    method: 'POST',
    path: '/hosts/:id/isolate',
    operationId: 'isolateHost',
    tag: 'Hosts',
    summary: 'Isolate host',
    description:
      'Network-contains the host: all inbound and outbound traffic is blocked except the connection to the Halvard cloud, so the agent stays manageable. ' +
      'Use during an active incident to stop lateral movement. Everyone using the host loses network access immediately, including remote sessions. ' +
      'Reversible with Release host.',
    params: [idParam('host')],
    body: { schema: ref('IsolateHostRequest'), description: 'Optional reason, recorded in the Halvard activity log.' },
    ok: { status: 200, schema: ref('Host'), description: 'The host, now isolated.' },
    errors: [404, 409],
    handler: (req, { store, orgId }) => unwrap(store.isolateHost(orgId, pathId(req))),
  },
  {
    method: 'POST',
    path: '/hosts/:id/release',
    operationId: 'releaseHost',
    tag: 'Hosts',
    summary: 'Release host',
    description: 'Reverses Isolate host: ends network isolation and restores normal network access. Use once the incident on the host is contained and the host is clean.',
    params: [idParam('host')],
    ok: { status: 200, schema: ref('Host'), description: 'The host, back online.' },
    errors: [404, 409],
    handler: (req, { store, orgId }) => unwrap(store.releaseHost(orgId, pathId(req))),
  },
  // Alerts
  {
    method: 'GET',
    path: '/alerts',
    operationId: 'listAlerts',
    tag: 'Alerts',
    summary: 'List alerts',
    description: 'Lists detections raised in your organisation, newest first.',
    params: [
      enumParam('severity', ALERT_SEVERITIES, 'Only alerts of this severity.'),
      enumParam('status', ALERT_STATUSES, 'Only open or only resolved alerts.'),
      { name: 'hostname', in: 'query', description: 'Only alerts raised on this host.', schema: { type: 'string', maxLength: 255 } },
      ...pageParams,
    ],
    ok: { status: 200, schema: ref('AlertPage'), description: 'A page of alerts.' },
    errors: [],
    handler: (req, { store, orgId }) => page(() => store.listAlerts(orgId, q(req))),
  },
  {
    method: 'GET',
    path: '/alerts/:id',
    operationId: 'getAlert',
    tag: 'Alerts',
    summary: 'Get an alert',
    description: 'Returns one alert with its full description, MITRE technique and resolution details.',
    params: [idParam('alert')],
    ok: { status: 200, schema: ref('Alert'), description: 'The alert.' },
    errors: [404],
    handler: (req, { store, orgId }) => found(store.getAlert(orgId, pathId(req)), 'alert'),
  },
  {
    method: 'POST',
    path: '/alerts/:id/resolve',
    operationId: 'resolveAlert',
    tag: 'Alerts',
    summary: 'Resolve alert',
    description:
      'Closes the alert after triage and records the analyst note. The alert stops counting toward the host risk score. ' +
      'Resolved alerts cannot be reopened; a repeat detection raises a new alert.',
    params: [idParam('alert')],
    body: { schema: ref('ResolveAlertRequest'), description: 'Optional analyst note.' },
    ok: { status: 200, schema: ref('Alert'), description: 'The resolved alert.' },
    errors: [404, 409],
    handler: (req, { store, orgId }) =>
      unwrap(store.resolveAlert(orgId, pathId(req), (req.body?.resolution_note as string | undefined) ?? undefined)),
  },
  // Vulnerabilities
  {
    method: 'GET',
    path: '/vulnerabilities',
    operationId: 'listVulnerabilities',
    tag: 'Vulnerabilities',
    summary: 'List vulnerabilities',
    description: 'Lists known vulnerabilities in software installed on your hosts, highest CVSS first.',
    params: [
      enumParam('severity', VULN_SEVERITIES, 'Only vulnerabilities of this severity.'),
      { name: 'host', in: 'query', description: 'Only vulnerabilities on this hostname.', schema: { type: 'string', maxLength: 255 } },
      ...pageParams,
    ],
    ok: { status: 200, schema: ref('VulnerabilityPage'), description: 'A page of vulnerabilities.' },
    errors: [],
    handler: (req, { store, orgId }) => page(() => store.listVulnerabilities(orgId, q(req))),
  },
  {
    method: 'GET',
    path: '/vulnerabilities/:id',
    operationId: 'getVulnerability',
    tag: 'Vulnerabilities',
    summary: 'Get a vulnerability',
    description: 'Returns one vulnerability finding with the installed and fixed versions.',
    params: [idParam('vulnerability finding')],
    ok: { status: 200, schema: ref('Vulnerability'), description: 'The vulnerability.' },
    errors: [404],
    handler: (req, { store, orgId }) => found(store.getVulnerability(orgId, pathId(req)), 'vulnerability'),
  },
  // Users
  {
    method: 'GET',
    path: '/users',
    operationId: 'listUsers',
    tag: 'Users',
    summary: 'List users',
    description: 'Lists people in your organisation whose sign-ins Halvard monitors, ordered by username.',
    params: [...pageParams],
    ok: { status: 200, schema: ref('UserPage'), description: 'A page of users.' },
    errors: [],
    handler: (req, { store, orgId }) => page(() => store.listUsers(orgId, q(req))),
  },
  {
    method: 'GET',
    path: '/users/:id',
    operationId: 'getUser',
    tag: 'Users',
    summary: 'Get a user',
    description: 'Returns one user with their department and number of active sessions.',
    params: [idParam('user')],
    ok: { status: 200, schema: ref('User'), description: 'The user.' },
    errors: [404],
    handler: (req, { store, orgId }) => found(store.getUser(orgId, pathId(req)), 'user'),
  },
  {
    method: 'POST',
    path: '/users/:id/revoke-sessions',
    operationId: 'revokeUserSessions',
    tag: 'Users',
    summary: 'Revoke sessions',
    description:
      'Signs the user out everywhere by ending all of their active sessions and refresh tokens. ' +
      'Use when an account may be compromised. The user must sign in again on every device. Cannot be undone, but does not lock the account.',
    params: [idParam('user')],
    ok: { status: 200, schema: ref('RevokeSessionsResult'), description: 'How many sessions were ended.' },
    errors: [404],
    handler: (req, { store, orgId }) => unwrap(store.revokeUserSessions(orgId, pathId(req))),
  },
];

/** Fastify path → OpenAPI path: /hosts/:id → /hosts/{id} */
export const toOpenApiPath = (p: string) => p.replace(/:([A-Za-z_]+)/g, '{$1}');

