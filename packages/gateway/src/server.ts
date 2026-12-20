import { createHash, randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import type { Json } from './core/canonical';
import { canDecide, requestHash, signApproval, verifyApproval, type Approval, type ApprovalStatus } from './core/approvals';
import { verifyChain, type AuditEntry, type AuditEvent } from './core/audit';
import { CatalogError, buildPath, filterQuery, type CatalogAction } from './core/catalog';
import type { Kms } from './core/kms';
import type { SigningKeys } from './core/keys';
import { explain, type ComponentMapping } from '@facet/runtime';
import { decideAction, outsideWindow, type UpstreamPolicy } from './core/policy';
import { decideRender, fieldsWith, holds, inScope, projectRecord, shapeList, toCsv, type RenderAllow, type RenderDecision, type Viewer } from './core/render';
import type { RateLimiter } from './core/ratelimit';
import { SessionError, issueSession, verifySession, type Session, type Surface } from './core/sessions';
import type { UpstreamCatalog } from './core/catalog';
import type { Field, ListOperation } from '@facet/spec-parser';
import type { GatewayStore, SessionState } from './stores/types';
import { UpstreamClient, UpstreamError } from './upstream/client';
import type { UpstreamConfig } from './upstream/registry';
import type { PublishedMappings } from './upstreams';
import { renamesSince, toPinnedList, toPinnedRecord, type Rename } from './core/compat';

export const API_SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'cross-origin-resource-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
} as const;

export const SERVICE_NAME = 'gateway';

/** Built-in elements that are not tied to one upstream. */
export const BUILTIN_ELEMENTS = { approvals: 'facet.approvals', audit: 'facet.audit' } as const;

export interface UpstreamBinding {
  readonly config: UpstreamConfig;
  readonly baseUrl: string;
  readonly catalog: UpstreamCatalog;
  readonly policy: UpstreamPolicy;
  /** Published mappings (M4b); absent for upstreams without component mappings. */
  readonly mappings?: PublishedMappings;
}

export interface GatewayLimits {
  /** Per session, per minute. */
  readonly reads: number;
  readonly writes: number;
  /** Per vendor key, per minute. */
  readonly sessions: number;
}

export interface GatewayDeps {
  readonly store: GatewayStore;
  readonly sessions: SessionState;
  readonly rateLimiter: RateLimiter;
  readonly kms: Kms;
  readonly keys: SigningKeys;
  readonly upstreams: Readonly<Record<string, UpstreamBinding>>;
  /** Origins allowed to call element endpoints from a browser. Vendor endpoints never get CORS. */
  readonly allowedOrigins: readonly string[];
  readonly limits?: GatewayLimits;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

const DEFAULT_LIMITS: GatewayLimits = { reads: 300, writes: 20, sessions: 600 };
/** How long a tenant's plan and residency are cached before the store is asked again. */
const TENANT_CACHE_MS = 30_000;
/** Rows one CSV export may hold, whatever the volume rules say. */
const EXPORT_MAX_ROWS = 5_000;
/** Upstream pages one export may read. */
const EXPORT_MAX_PAGES = 50;

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/**
 * Caps a list read's page size at `max` through the spec's own limit parameter. Under a row cap
 * (`capped`) the paging parameters are dropped too: the cap means one page, not one page at a time.
 */
function clampLimit(list: ListOperation, query: URLSearchParams, max: number | undefined, capped: boolean): void {
  if (max === undefined) return;
  const p = list.pagination;
  if (capped) {
    for (const name of [p.style === 'cursor' ? p.cursorParam : undefined, p.style === 'offset' ? p.offsetParam : undefined, p.style === 'page' ? p.pageParam : undefined]) {
      if (name !== undefined) query.delete(name);
    }
  }
  const name = pageSizeParam(list);
  if (name === undefined) return;
  // Never above what the spec allows for one page.
  const specMax = list.params.find((x) => x.name === name)?.field.maximum;
  const cap = specMax === undefined ? max : Math.min(max, specMax);
  const asked = Number(query.get(name));
  if (!Number.isInteger(asked) || asked <= 0 || asked > cap) query.set(name, String(cap));
}

const pageSizeParam = (list: ListOperation): string | undefined => {
  const p = list.pagination;
  return p.style === 'cursor' || p.style === 'offset' ? p.limitParam : p.style === 'page' ? p.sizeParam : undefined;
};

/** The next-page cursor a list response carries, at the places APIs usually put it. */
function nextCursorOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  for (const key of ['next_cursor', 'nextCursor', 'next_page_token', 'cursor']) {
    const v = Object.hasOwn(b, key) ? b[key] : undefined;
    if (typeof v === 'string' && v !== '' && v.length <= 512) return v;
  }
  for (const key of ['meta', 'pagination']) {
    if (Object.hasOwn(b, key)) {
      const v = nextCursorOf(b[key]);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

/**
 * ETags seen by the browser carry a hash of the render decision, so a cached body is only reused
 * while the same policy applies to the same viewer. The upstream's own ETag rides inside.
 */
const decisionTag = (d: RenderAllow, pinned?: string): string =>
  createHash('sha256').update(JSON.stringify([d.fields, d.rowScopes, d.maxRows?.value ?? null, pinned ?? null])).digest('base64url').slice(0, 16);

/** The header an embed sends to pin the element version it was built for (M4b). */
export const PIN_HEADER = 'facet-element-version';
const wrapEtag = (upstream: string, tag: string): string => `"${tag}.${Buffer.from(upstream, 'utf8').toString('base64url')}"`;
function unwrapEtag(header: string, tag: string): string | undefined {
  const m = /^"([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{1,400})"$/.exec(header.trim());
  if (m?.[1] !== tag || m[2] === undefined) return undefined;
  return Buffer.from(m[2], 'base64url').toString('utf8');
}

const bearer = (req: FastifyRequest): string | undefined => {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return undefined;
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{10,4096})$/.exec(h);
  return m?.[1];
};

export const hashVendorKey = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex');

/** Builds the gateway server. Pure construction: no listening; I/O only through `deps`. */
export function buildServer(deps: GatewayDeps, opts: FastifyServerOptions = {}): FastifyInstance {
  const now = deps.now ?? Date.now;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const iso = (): string => new Date(now()).toISOString();
  const clients = new Map<string, UpstreamClient>(
    Object.entries(deps.upstreams).map(([id, u]) => [id, new UpstreamClient({ config: u.config, baseUrl: u.baseUrl, store: deps.store, kms: deps.kms, ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }) })]),
  );
  const knownElements = new Set<string>([...Object.values(BUILTIN_ELEMENTS), ...Object.values(deps.upstreams).flatMap((u) => [...u.catalog.elements])]);
  const auditReaders = new Set(Object.values(deps.upstreams).flatMap((u) => u.policy.auditReaders));

  const app = Fastify({
    logger: false,
    bodyLimit: 65_536,
    // Reject unknown properties instead of silently dropping them; never coerce types.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, allErrors: false } },
    ...opts,
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.headers(API_SECURITY_HEADERS);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message, ...err.extra });
    const status = typeof (err as { statusCode?: unknown }).statusCode === 'number' ? (err as { statusCode: number }).statusCode : 500;
    if (status < 500) return reply.code(status).send({ error: status === 404 ? 'not_found' : 'bad_request', message: err instanceof Error ? err.message : 'Bad request.' });
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong in the gateway.' });
  });

  const audit = (e: Omit<AuditEvent, 'at'>): Promise<AuditEntry> => deps.store.appendAudit({ ...e, at: iso() });
  const userActor = (s: Session) => ({ type: 'user' as const, id: s.userId, role: s.role });

  const limit = async (key: string, max: number, reply: FastifyReply): Promise<void> => {
    const r = await deps.rateLimiter.hit(key, max, 60_000);
    reply.header('ratelimit-limit', String(max)).header('ratelimit-remaining', String(r.remaining));
    if (!r.allowed) {
      reply.header('retry-after', String(Math.ceil(r.resetMs / 1000)));
      throw new HttpError(429, 'rate_limited', 'Too many requests for this session. Try again shortly.');
    }
  };

  const vendorAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    const key = bearer(req);
    const vendor = key === undefined || !key.startsWith('fct_sk_') ? undefined : await deps.store.vendorByKeyHash(hashVendorKey(key));
    if (vendor === undefined) throw new HttpError(401, 'unauthorized', 'A valid vendor server key is required.');
    await limit(`v:${vendor.id}`, limits.sessions, reply);
    return vendor;
  };

  const sessionAuth = async (req: FastifyRequest, reply: FastifyReply, kind: 'read' | 'write'): Promise<Session> => {
    const token = bearer(req);
    let session: Session;
    try {
      if (token === undefined) throw new SessionError('missing');
      session = await verifySession(deps.keys, token, now());
    } catch (e) {
      if (e instanceof SessionError) throw new HttpError(401, 'unauthorized', 'A valid element session is required.');
      throw e;
    }
    if (await deps.sessions.isRevoked(session.jti)) throw new HttpError(401, 'unauthorized', 'A valid element session is required.');
    await limit(`s:${session.jti}:${kind}`, kind === 'read' ? limits.reads : limits.writes, reply);
    return session;
  };

  // Authentication runs in onRequest, before body parsing and schema validation, so an
  // unauthenticated caller learns nothing about request shapes.
  const authed = new WeakMap<FastifyRequest, Session>();
  const vendors = new WeakMap<FastifyRequest, { id: string; name: string }>();
  const onSession = (kind: 'read' | 'write') => async (req: FastifyRequest, reply: FastifyReply) => {
    authed.set(req, await sessionAuth(req, reply, kind));
  };
  const onVendor = async (req: FastifyRequest, reply: FastifyReply) => {
    vendors.set(req, await vendorAuth(req, reply));
  };
  const sessionOf = (req: FastifyRequest): Session => {
    const s = authed.get(req);
    if (s === undefined) throw new HttpError(401, 'unauthorized', 'A valid element session is required.');
    return s;
  };
  const vendorOf = (req: FastifyRequest) => {
    const v = vendors.get(req);
    if (v === undefined) throw new HttpError(401, 'unauthorized', 'A valid vendor server key is required.');
    return v;
  };

  const requireElement = async (s: Session, element: string, target: Record<string, Json>): Promise<void> => {
    if (s.elements.includes(element)) return;
    await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'access.denied', decision: 'deny', rule: 'session:element-not-granted', target: { element, ...target } });
    throw new HttpError(403, 'forbidden', 'This element is not part of your session.', { rule: 'session:element-not-granted' });
  };

  const upstreamFailure = (e: unknown): never => {
    if (e instanceof UpstreamError) {
      const status = e.code === 'busy' ? 503 : e.code === 'timeout' ? 504 : 502;
      throw new HttpError(status, `upstream_${e.code}`, e.code === 'busy' ? 'The upstream is at its rate limit. Try again shortly.' : 'The upstream service did not answer correctly.');
    }
    throw e;
  };

  /** Runs an action upstream and reports the outcome. Never returns upstream credentials. */
  const execute = async (tenantId: string, entry: CatalogAction, pathParams: Readonly<Record<string, string>>, body: Json | null) => {
    const client = clients.get(entry.upstream);
    if (client === undefined) throw new HttpError(404, 'not_found', 'Unknown upstream.');
    const path = buildPath(entry.action.path, pathParams);
    try {
      const r = await client.call(tenantId, entry.action.method, path, undefined, body ?? undefined);
      return { status: r.status, ok: r.status >= 200 && r.status < 300, body: r.body };
    } catch (e) {
      return upstreamFailure(e);
    }
  };

  const validateBody = (entry: CatalogAction, body: unknown): Json | null => {
    const a = entry.action;
    if (body === undefined || body === null) {
      if (a.bodyRequired) throw new HttpError(400, 'bad_request', 'This action needs a body.');
      return null;
    }
    if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_request', 'The body must be an object.');
    const allowed = new Set(a.body.map((f) => f.path.split('.')[0]));
    for (const k of Object.keys(body)) if (!allowed.has(k)) throw new HttpError(400, 'bad_request', `Unknown field: ${k.slice(0, 60)}`);
    return body as Json;
  };

  const publicApproval = (a: Approval) => {
    const { signature: _s, requestHash: _h, ...rest } = a;
    return rest;
  };

  // ---------- render policy (principle 2a) ----------
  const tenantCache = new Map<string, { at: number; tier: string; dataResidency: string }>();
  /** The viewer: role and surface from the signed session, plan and residency from the tenant record. */
  const viewerOf = async (s: Session): Promise<Viewer> => {
    let t = tenantCache.get(s.tenantId);
    if (t === undefined || now() - t.at > TENANT_CACHE_MS) {
      const tenant = await deps.store.getTenant(s.tenantId);
      if (tenant === undefined) throw new HttpError(401, 'unauthorized', 'A valid element session is required.');
      t = { at: now(), tier: tenant.tier, dataResidency: tenant.dataResidency };
      tenantCache.set(s.tenantId, t);
    }
    return { tenantId: s.tenantId, role: s.role, surface: s.surface, tier: t.tier, dataResidency: t.dataResidency };
  };
  const bindingOfElement = (element: string): UpstreamBinding | undefined =>
    Object.values(deps.upstreams).find((u) => u.catalog.elements.has(element));
  const renderOf = (element: string, viewer: Viewer): RenderDecision => {
    const binding = bindingOfElement(element);
    return decideRender(element, binding === undefined ? undefined : binding.policy.manifests[element], viewer, now());
  };
  /**
   * The renames to undo for an embed pinned to an older element version (principle 7).
   * No header, or the current version: nothing to undo. A version this element never had: refused.
   */
  const pinOf = (req: FastifyRequest, element: string): { version?: string; renames: Rename[] } => {
    const h = req.headers[PIN_HEADER];
    if (h === undefined) return { renames: [] };
    const manifest = bindingOfElement(element)?.policy.manifests[element];
    const version = typeof h === 'string' ? h.trim() : '';
    const renames = manifest === undefined ? undefined : renamesSince(manifest, version);
    if (renames === undefined) throw new HttpError(404, 'version_unavailable', 'This element version is not served.');
    return { version, renames };
  };
  const renderDetails = (d: RenderAllow): Record<string, Json> => ({
    rules: [...d.rules], masked: fieldsWith(d, 'masked'), hidden: fieldsWith(d, 'hidden'),
    ...(d.maxRows === undefined ? {} : { maxRows: d.maxRows.value }),
  });
  /**
   * For an item action under a row scope: fetches the record through the spec's detail read and
   * returns the scope rule it breaks, if any. Fails closed when the record cannot be checked.
   */
  const outOfScope = async (tenantId: string, entry: CatalogAction, params: Readonly<Record<string, string>>, d: RenderAllow): Promise<string | undefined> => {
    const first = d.rowScopes[0]?.rule;
    if (entry.action.scope !== 'item') return undefined;
    const detail = entry.resource.detail;
    const client = clients.get(entry.upstream);
    if (detail === undefined || client === undefined) return first;
    let res;
    try {
      res = await client.call(tenantId, 'get', buildPath(detail.path, params));
    } catch (e) {
      if (e instanceof CatalogError) return first;
      return upstreamFailure(e);
    }
    if (res.status < 200 || res.status >= 300) return first;
    return d.rowScopes.find((sc) => !sc.keep.every((c) => holds(c, res.body)))?.rule;
  };
  /** Denies the request (and logs it) unless the element may render for this viewer. */
  const requireRender = async (s: Session, viewer: Viewer, element: string, action: string, target: Record<string, Json>, reply: FastifyReply): Promise<RenderAllow> => {
    const d = renderOf(element, viewer);
    if (d.decision === 'deny') {
      await audit({ tenantId: s.tenantId, actor: userActor(s), action, decision: 'deny', rule: d.rule, target: { ...target, element }, details: { surface: viewer.surface, tier: viewer.tier } });
      throw new HttpError(403, 'not_available', d.reason, { decision: 'deny', rule: d.rule });
    }
    if (d.readsPerMinute !== undefined) await limit(`e:${s.jti}:${element}`, d.readsPerMinute.value, reply);
    return d;
  };

  app.register(cors, {
    delegator: (req, cb) => {
      // Vendor (server-to-server) endpoints are never callable from a browser.
      const vendorRoute = (req.url ?? '').startsWith('/v1/sessions');
      cb(null, {
        origin: vendorRoute ? false : [...deps.allowedOrigins],
        methods: ['GET', 'POST'],
        allowedHeaders: ['authorization', 'content-type', 'if-none-match', PIN_HEADER],
        exposedHeaders: ['etag', 'content-disposition', 'x-facet-truncated', 'ratelimit-limit', 'ratelimit-remaining', 'retry-after'],
        credentials: false,
        maxAge: 600,
      });
    },
  });

  // Routes live inside a plugin so hooks added by callers before ready()
  // (e.g. the tenant-escape route inventory) see every route.
  app.register(async (r) => {
    r.get('/healthz', async () => ({ status: 'ok', service: SERVICE_NAME }));
    r.get('/readyz', async (_req, reply) => {
      try {
        await Promise.all([deps.store.ping(), deps.sessions.ping()]);
        return { status: 'ready', service: SERVICE_NAME };
      } catch {
        return reply.code(503).send({ status: 'not_ready', service: SERVICE_NAME });
      }
    });
    r.get('/.well-known/jwks.json', async (_req, reply) => {
      reply.header('cache-control', 'public, max-age=300');
      return deps.keys.jwks;
    });

    // ---------- vendor backend: sessions ----------
    r.post<{ Body: { tenantId: string; user: { id: string; role: string }; elements: string[]; surface?: Surface; ttlSeconds?: number } }>(
      '/v1/sessions',
      {
        onRequest: onVendor,
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['tenantId', 'user', 'elements'],
            properties: {
              tenantId: { type: 'string', maxLength: 64 },
              user: { type: 'object', additionalProperties: false, required: ['id', 'role'], properties: { id: { type: 'string', maxLength: 128 }, role: { type: 'string', maxLength: 40 } } },
              elements: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', maxLength: 120 } },
              surface: { type: 'string', enum: ['web', 'iframe', 'mcp'] },
              ttlSeconds: { type: 'integer', minimum: 300, maximum: 900 },
            },
          },
        },
      },
      async (req, reply) => {
        const vendor = vendorOf(req);
        const tenant = await deps.store.tenantOfVendor(vendor.id, req.body.tenantId);
        if (tenant === undefined) throw new HttpError(404, 'not_found', 'No such tenant for this vendor.');
        const unknown = req.body.elements.filter((e) => !knownElements.has(e));
        if (unknown.length > 0) throw new HttpError(400, 'bad_request', `Unknown elements: ${unknown.slice(0, 5).join(', ')}`);
        let issued;
        try {
          issued = await issueSession(deps.keys, {
            vendorId: vendor.id, tenantId: tenant.id, userId: req.body.user.id, role: req.body.user.role, elements: req.body.elements,
            surface: req.body.surface ?? 'web', ...(req.body.ttlSeconds === undefined ? {} : { ttlSeconds: req.body.ttlSeconds }),
          }, now());
        } catch (e) {
          if (e instanceof SessionError) throw new HttpError(400, 'bad_request', e.message);
          throw e;
        }
        await audit({
          tenantId: tenant.id, actor: { type: 'vendor', id: vendor.id }, action: 'session.issued', decision: 'allow', rule: 'vendor:owns-tenant',
          target: { sessionId: issued.session.jti, userId: issued.session.userId, role: issued.session.role, elements: [...issued.session.elements], surface: issued.session.surface },
        });
        return reply.code(201).send({ token: issued.token, sessionId: issued.session.jti, expiresAt: new Date(issued.session.expiresAt * 1000).toISOString() });
      },
    );

    r.post<{ Body: { token: string } }>(
      '/v1/sessions/revoke',
      { onRequest: onVendor, schema: { body: { type: 'object', additionalProperties: false, required: ['token'], properties: { token: { type: 'string', maxLength: 4096 } } } } },
      async (req, reply) => {
        const vendor = vendorOf(req);
        let s: Session;
        try {
          s = await verifySession(deps.keys, req.body.token, now());
        } catch {
          throw new HttpError(404, 'not_found', 'No such active session.');
        }
        if (s.vendorId !== vendor.id) throw new HttpError(404, 'not_found', 'No such active session.');
        await deps.sessions.revoke(s.jti, s.expiresAt);
        await audit({ tenantId: s.tenantId, actor: { type: 'vendor', id: vendor.id }, action: 'session.revoked', decision: 'allow', rule: 'vendor:owns-session', target: { sessionId: s.jti, userId: s.userId } });
        return reply.code(204).send();
      },
    );

    // ---------- element: who am I ----------
    r.get('/v1/session', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      return { userId: s.userId, role: s.role, elements: s.elements, surface: s.surface, expiresAt: new Date(s.expiresAt * 1000).toISOString() };
    });

    // ---------- element: render decision ----------
    // What an element may show this viewer, decided before anything renders. Logged as `render`.
    r.get<{ Params: { element: string } }>('/v1/elements/:element', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      const element = req.params.element;
      await requireElement(s, element, {});
      if ((Object.values(BUILTIN_ELEMENTS) as string[]).includes(element)) {
        return { element, decision: 'allow', rule: `builtin:${element}`, rules: [], fields: {}, export: { allowed: false }, copy: { allowed: false } };
      }
      const viewer = await viewerOf(s);
      const d = renderOf(element, viewer);
      if (d.decision === 'deny') {
        await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'render', decision: 'deny', rule: d.rule, target: { element }, details: { surface: viewer.surface, tier: viewer.tier } });
        return { element, decision: 'deny', rule: d.rule, reason: d.reason };
      }
      await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'render', decision: d.decision, rule: d.rule, target: { element }, details: { ...renderDetails(d), surface: viewer.surface, tier: viewer.tier } });
      const owner = bindingOfElement(element);
      const manifest = owner?.policy.manifests[element];
      const spec = owner?.catalog.resourceOf(element);
      // The element's resource as the spec describes it (schema only), limited to the fields this viewer
      // may see, so the runtime can list, label and act without a copy of the spec (M5).
      const visible = (fs: readonly Field[]) => fs.filter((f) => Object.hasOwn(d.fields, f.path));
      const resource = spec === undefined ? undefined : { ...spec, fields: visible(spec.fields), ...(spec.listFields === undefined ? {} : { listFields: visible(spec.listFields) }) };
      return {
        element, decision: d.decision, rule: d.rule, rules: d.rules, fields: d.fields,
        ...(owner === undefined ? {} : { upstream: owner.config.id }),
        ...(resource === undefined ? {} : { resource }),
        ...(d.maxRows === undefined ? {} : { maxRows: d.maxRows.value }),
        export: { allowed: d.export.allowed }, copy: { allowed: d.copy.allowed },
        ...(manifest === undefined ? {} : { explain: explain(manifest) }),
      };
    });

    // ---------- element: published mapping (M4b) ----------
    // The approved mapping an embed binds with, at its pinned version (or the current one). Mappings are
    // schema only: field names, prop names and value conversions; no customer data.
    r.get<{ Params: { element: string } }>('/v1/elements/:element/mapping', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      const element = req.params.element;
      await requireElement(s, element, {});
      const binding = bindingOfElement(element);
      const manifest = binding?.policy.manifests[element];
      const published = binding?.mappings;
      if (binding === undefined || manifest === undefined || published?.current === undefined) throw new HttpError(404, 'not_found', 'This element has no published mapping.');
      const d = renderOf(element, await viewerOf(s));
      if (d.decision === 'deny') throw new HttpError(403, 'not_available', d.reason);
      const pin = pinOf(req, element);
      const version = pin.version ?? manifest.lifecycle.version;
      const resource = manifest.resource;
      const strip = (ms: readonly ComponentMapping[]) => ms.filter((m) => m.resource === resource).map(({ bindings, events, ...m }) => ({
        ...m,
        bindings: bindings.map(({ reasons: _r, ...b }) => b),
        events: events.map(({ reasons: _r, ...e }) => e),
      }));
      if (version === manifest.lifecycle.version) {
        return { element, version, current: true, spec: published.current.spec, library: published.current.library, mappings: strip(published.current.mappings) };
      }
      const a = published.archive.get(`${element}@${version}`);
      if (a === undefined) throw new HttpError(404, 'version_unavailable', 'This element version is not served.');
      return { element, version, current: false, spec: a.spec, library: a.library, mappings: strip(a.mappings) };
    });

    // ---------- element: reads ----------
    /** Resolves a read path to its catalog entry, checking grant and render policy. */
    const resolveRead = async (req: FastifyRequest<{ Params: { upstream: string; '*': string }; Querystring: Record<string, unknown> }>, reply: FastifyReply, action: 'read' | 'export') => {
      const s = sessionOf(req);
      const binding = Object.hasOwn(deps.upstreams, req.params.upstream) ? deps.upstreams[req.params.upstream] : undefined;
      const client = clients.get(req.params.upstream);
      if (binding === undefined || client === undefined) throw new HttpError(404, 'not_found', 'Unknown upstream.');
      let match;
      try {
        match = binding.catalog.matchRead(`/${req.params['*']}`);
      } catch (e) {
        if (e instanceof CatalogError) throw new HttpError(400, 'bad_request', e.message);
        throw e;
      }
      if (match === undefined) throw new HttpError(404, 'not_found', 'No such read in this API.');
      const element = match.read.element;
      const target: Record<string, Json> = { upstream: binding.config.id, operationId: match.read.operation.operationId, pathParams: match.params };
      await requireElement(s, element, target);
      const viewer = await viewerOf(s);
      const d = await requireRender(s, viewer, element, action, target, reply);
      let query;
      try {
        query = filterQuery(match.read.operation, req.query);
      } catch (e) {
        if (e instanceof CatalogError) throw new HttpError(400, 'bad_request', e.message);
        throw e;
      }
      const list = match.read.resource.list;
      const isList = list !== undefined && list.operationId === match.read.operation.operationId;
      if (isList) clampLimit(list, query, action === 'export' ? Math.min(d.maxRows?.value ?? EXPORT_MAX_ROWS, EXPORT_MAX_ROWS) : d.maxRows?.value, d.maxRows !== undefined);
      return { s, binding, client, match, element, target: { ...target, element }, d, query, isList, itemsPath: list?.itemsPath ?? [] };
    };

    r.get<{ Params: { upstream: string; '*': string }; Querystring: Record<string, unknown> }>('/v1/upstreams/:upstream/*', { onRequest: onSession('read') }, async (req, reply) => {
      const { s, client, match, target, d, query, isList, itemsPath, element } = await resolveRead(req, reply, 'read');
      const pin = pinOf(req, element);
      const tag = decisionTag(d, pin.version);
      const incoming = typeof req.headers['if-none-match'] === 'string' ? unwrapEtag(req.headers['if-none-match'], tag) : undefined;
      let res;
      try {
        res = await client.call(s.tenantId, 'get', buildPath(match.read.operation.path, match.params), query, undefined, incoming);
      } catch (e) {
        return upstreamFailure(e);
      }
      if (res.status === 401 || res.status === 403) throw new HttpError(502, 'upstream_auth', 'The upstream refused the stored credential.');
      if (res.status >= 500) throw new HttpError(502, 'upstream_error', 'The upstream service failed.');
      if (res.status >= 400) {
        await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'read', decision: d.decision, rule: d.rule, target, details: { status: res.status } });
        // Upstream error bodies are not classified: none of their text reaches the browser.
        return reply.code(res.status).send({ error: res.status === 404 ? 'not_found' : 'upstream_status', status: res.status });
      }
      let body: unknown = null;
      const details: Record<string, Json> = { status: res.status, ...renderDetails(d) };
      if (res.status !== 304) {
        if (isList) {
          const shaped = shapeList(res.body, itemsPath, d);
          body = toPinnedList(shaped.body, itemsPath, pin.renames);
          details.rowsRemoved = shaped.rowsRemoved;
          details.rowsCapped = shaped.rowsCapped;
        } else if (!inScope(res.body, d)) {
          // Out of scope reads exactly like a record that does not exist.
          const rule = d.rowScopes.find((sc) => !sc.keep.every((c) => holds(c, res.body)))?.rule ?? d.rule;
          await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'read', decision: 'deny', rule, target, details: { status: 404 } });
          return reply.code(404).send({ error: 'not_found', status: 404 });
        } else {
          body = toPinnedRecord(projectRecord(res.body, d), pin.renames);
        }
        if (pin.version !== undefined) details.pinnedVersion = pin.version;
      }
      await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'read', decision: d.decision, rule: d.rule, target, details });
      if (res.etag !== undefined) reply.header('etag', wrapEtag(res.etag, tag));
      reply.header('cache-control', 'private, no-cache');
      return reply.code(res.status).send(res.status === 304 ? undefined : body);
    });

    // ---------- element: export (server-side CSV; denied unless a manifest rule allows it) ----------
    r.get<{ Params: { upstream: string; '*': string }; Querystring: Record<string, unknown> }>('/v1/export/:upstream/*', { onRequest: onSession('read') }, async (req, reply) => {
      const { s, client, match, target, d, query, isList, itemsPath, binding, element } = await resolveRead(req, reply, 'export');
      if (!isList) throw new HttpError(404, 'not_found', 'Only lists can be exported.');
      if (!d.export.allowed) {
        await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'export', decision: 'deny', rule: d.export.rule, target });
        throw new HttpError(403, 'not_available', 'Exporting this list is not part of your access.', { decision: 'deny', rule: d.export.rule });
      }
      // Follow the spec's cursor server-side (unless a row cap makes the view one page), up to the export limit.
      const list = match.read.resource.list;
      const cursorParam = list?.pagination.style === 'cursor' && d.maxRows === undefined ? list.pagination.cursorParam : undefined;
      const rows: Record<string, unknown>[] = [];
      let rowsRemoved = 0;
      let truncated = false;
      for (let page = 0; ; page++) {
        let res;
        try {
          res = await client.call(s.tenantId, 'get', buildPath(match.read.operation.path, match.params), query);
        } catch (e) {
          return upstreamFailure(e);
        }
        if (res.status < 200 || res.status >= 300) throw new HttpError(502, 'upstream_error', 'The upstream service did not return the list.');
        const shaped = shapeList(res.body, itemsPath, d);
        const items = itemsPath.reduce<unknown>((cur, k) => (typeof cur === 'object' && cur !== null && Object.hasOwn(cur, k) ? (cur as Record<string, unknown>)[k] : undefined), shaped.body);
        if (Array.isArray(items)) rows.push(...(items as Record<string, unknown>[]));
        rowsRemoved += shaped.rowsRemoved;
        const next = cursorParam === undefined ? undefined : nextCursorOf(res.body);
        if (next === undefined || cursorParam === undefined) break;
        if (rows.length >= EXPORT_MAX_ROWS || page >= EXPORT_MAX_PAGES) {
          truncated = true;
          break;
        }
        query.set(cursorParam, next);
      }
      if (rows.length > EXPORT_MAX_ROWS) {
        rows.length = EXPORT_MAX_ROWS;
        truncated = true;
      }
      const manifest = binding.policy.manifests[element];
      const columns = (manifest?.fields ?? []).filter((f) => d.fields[f.path] !== 'hidden' && f.classification !== 'secret' && !manifest?.fields.some((g) => g.path.startsWith(`${f.path}.`)));
      await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'export', decision: d.decision === 'mask' ? 'mask' : 'allow', rule: d.export.rule, target, details: { ...renderDetails(d), rows: rows.length, rowsRemoved, truncated } });
      if (truncated) reply.header('x-facet-truncated', 'true');
      const name = `${element.replace(/[^a-z0-9.-]/gi, '_')}-${iso().slice(0, 10)}.csv`;
      reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`);
      return reply.code(200).send(toCsv(rows, columns.map((c) => ({ path: c.path, label: c.label }))));
    });

    // ---------- element: action states (what each button should show for this session) ----------
    r.get('/v1/actions', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      const viewer = await viewerOf(s);
      const out = [];
      for (const binding of Object.values(deps.upstreams)) {
        for (const entry of binding.catalog.actions) {
          if (!s.elements.includes(entry.element)) continue;
          const d = decideAction(binding.policy, entry, s, viewer, now());
          out.push({ upstream: binding.config.id, operationId: entry.action.operationId, element: entry.element, label: entry.action.label, decision: d.decision, reason: d.reason, rule: d.rule });
        }
      }
      return { actions: out };
    });

    // ---------- element: actions ----------
    r.post<{ Body: { upstream: string; operationId: string; params?: Record<string, string>; body?: unknown } }>(
      '/v1/actions',
      {
        onRequest: onSession('write'),
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['upstream', 'operationId'],
            properties: {
              upstream: { type: 'string', maxLength: 40 },
              operationId: { type: 'string', maxLength: 120 },
              params: { type: 'object', maxProperties: 10, additionalProperties: { type: 'string', maxLength: 200 } },
              body: {},
            },
          },
        },
      },
      async (req, reply) => {
        const s = sessionOf(req);
        const binding = Object.hasOwn(deps.upstreams, req.body.upstream) ? deps.upstreams[req.body.upstream] : undefined;
        const entry = binding?.catalog.action(req.body.operationId);
        if (binding === undefined || entry === undefined) throw new HttpError(404, 'not_found', 'No such action in this API.');
        const params = req.body.params ?? {};
        try {
          buildPath(entry.action.path, params);
        } catch (e) {
          if (e instanceof CatalogError) throw new HttpError(400, 'bad_request', e.message);
          throw e;
        }
        const body = validateBody(entry, req.body.body);
        const viewer = await viewerOf(s);
        const decision = decideAction(binding.policy, entry, s, viewer, now());
        const target: Record<string, Json> = { upstream: binding.config.id, operationId: entry.action.operationId, element: entry.element, pathParams: params };

        if (decision.decision === 'block') {
          await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'action.blocked', decision: 'block', rule: decision.rule, target, details: { surface: s.surface } });
          throw new HttpError(403, 'blocked', decision.reason, { decision: 'block', rule: decision.rule });
        }
        // Row scopes bind actions too: a viewer can only act on records they may see.
        const render = renderOf(entry.element, viewer);
        if (render.decision !== 'deny' && render.rowScopes.length > 0) {
          const outOf = await outOfScope(s.tenantId, entry, params, render);
          if (outOf !== undefined) {
            await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'action.blocked', decision: 'block', rule: outOf, target, details: { surface: s.surface } });
            throw new HttpError(404, 'not_found', 'No such record.', { rule: outOf });
          }
        }

        if (decision.decision === 'approval') {
          const requestedAt = iso();
          const req0 = {
            tenantId: s.tenantId, upstream: binding.config.id, operationId: entry.action.operationId, label: entry.action.label, element: entry.element,
            pathParams: params, body, requestedBy: { userId: s.userId, role: s.role }, requestedAt,
            expiresAt: new Date(now() + binding.policy.approvalTtlSeconds * 1000).toISOString(), approvers: [...decision.approvers], rule: decision.rule,
          };
          const approval: Approval = { ...req0, id: randomUUID(), requestHash: requestHash(req0), status: 'pending' };
          await deps.store.createApproval(approval);
          await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'action.requested', decision: 'approval', rule: decision.rule, target: { ...target, approvalId: approval.id }, details: { surface: s.surface } });
          return reply.code(202).send({ decision: 'approval', reason: decision.reason, approval: publicApproval(approval) });
        }

        const result = await execute(s.tenantId, entry, params, body);
        await audit({ tenantId: s.tenantId, actor: userActor(s), action: result.ok ? 'action.executed' : 'action.failed', decision: 'allow', rule: decision.rule, target, details: { status: result.status, surface: s.surface } });
        return reply.code(200).send({ decision: 'allow', result: { status: result.status, ok: result.ok, body: result.body } });
      },
    );

    // ---------- element: approvals ----------
    const STATUSES: readonly ApprovalStatus[] = ['pending', 'approved', 'rejected', 'executed', 'failed', 'expired'];

    r.get<{ Querystring: { status?: string } }>('/v1/approvals', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      await requireElement(s, BUILTIN_ELEMENTS.approvals, {});
      const status = req.query.status;
      if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) throw new HttpError(400, 'bad_request', 'Unknown status.');
      const list = await deps.store.listApprovals(s.tenantId, status as ApprovalStatus | undefined);
      return {
        approvals: list.map((a) => ({ ...publicApproval(a), canDecide: canDecide(a, { userId: s.userId, role: s.role }, now()).ok })),
      };
    });

    r.get<{ Params: { id: string } }>('/v1/approvals/:id', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      await requireElement(s, BUILTIN_ELEMENTS.approvals, {});
      const a = await deps.store.getApproval(s.tenantId, req.params.id);
      if (a === undefined) throw new HttpError(404, 'not_found', 'No such approval request.');
      return { approval: publicApproval(a), canDecide: canDecide(a, { userId: s.userId, role: s.role }, now()).ok };
    });

    const decide = (verdict: 'approve' | 'reject') =>
      async (req: FastifyRequest<{ Params: { id: string }; Body: { note?: string } | undefined }>) => {
        const s = sessionOf(req);
        await requireElement(s, BUILTIN_ELEMENTS.approvals, { approvalId: req.params.id });
        const a = await deps.store.getApproval(s.tenantId, req.params.id);
        if (a === undefined) throw new HttpError(404, 'not_found', 'No such approval request.');
        const target: Record<string, Json> = { upstream: a.upstream, operationId: a.operationId, approvalId: a.id, pathParams: a.pathParams };
        const check = canDecide(a, { userId: s.userId, role: s.role }, now());
        if (!check.ok) {
          if (check.status === 410) await deps.store.updateApproval(s.tenantId, a.id, 'pending', { ...a, status: 'expired' });
          await audit({ tenantId: s.tenantId, actor: userActor(s), action: `approval.${verdict}.refused`, decision: 'deny', rule: check.rule, target });
          throw new HttpError(check.status, check.status === 403 ? 'forbidden' : check.status === 409 ? 'conflict' : 'expired', check.reason, { rule: check.rule });
        }
        if (verdict === 'approve') {
          const owner = Object.hasOwn(deps.upstreams, a.upstream) ? deps.upstreams[a.upstream] : undefined;
          const late = owner === undefined ? undefined : outsideWindow(owner.policy, a.operationId, now());
          if (late !== undefined) {
            // The request stays pending: it can be approved again inside the window, until it expires.
            await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'approval.approve.refused', decision: 'deny', rule: late.rule, target });
            throw new HttpError(403, 'blocked', late.reason, { decision: 'block', rule: late.rule });
          }
        }
        const decidedAt = iso();
        const note = req.body?.note;
        const decided: Approval = {
          ...a,
          status: verdict === 'approve' ? 'approved' : 'rejected',
          decidedBy: { userId: s.userId, role: s.role },
          decidedAt,
          ...(note === undefined ? {} : { note }),
          ...(verdict === 'approve' ? { signature: await signApproval(deps.keys, a.id, a.requestHash, s.userId, decidedAt) } : {}),
        };
        if (!(await deps.store.updateApproval(s.tenantId, a.id, 'pending', decided))) {
          throw new HttpError(409, 'conflict', 'Someone else decided this request first.');
        }
        await audit({ tenantId: s.tenantId, actor: userActor(s), action: verdict === 'approve' ? 'approval.approved' : 'approval.rejected', decision: verdict === 'approve' ? 'allow' : 'deny', rule: `approval:${verdict === 'approve' ? 'approver' : 'rejected-by'}:${s.role}`, target });
        if (verdict === 'reject') return { approval: publicApproval(decided) };

        // Execute exactly once: re-read, verify the signed record is unchanged, then run.
        const stored = await deps.store.getApproval(s.tenantId, a.id);
        const binding = deps.upstreams[a.upstream];
        const entry = binding?.catalog.action(a.operationId);
        if (stored === undefined || entry === undefined || !(await verifyApproval(deps.keys, stored))) {
          await audit({ tenantId: s.tenantId, actor: { type: 'system', id: 'gateway' }, action: 'action.refused', decision: 'deny', rule: 'approval:signature-invalid', target });
          if (stored !== undefined) await deps.store.updateApproval(s.tenantId, a.id, 'approved', { ...stored, status: 'failed', result: { status: 0, ok: false } });
          throw new HttpError(409, 'conflict', 'The approved request no longer matches what was approved. Nothing was run.');
        }
        let result;
        try {
          result = await execute(s.tenantId, entry, stored.pathParams, stored.body);
        } catch (e) {
          await deps.store.updateApproval(s.tenantId, a.id, 'approved', { ...stored, status: 'failed', result: { status: 0, ok: false } });
          await audit({ tenantId: s.tenantId, actor: { type: 'system', id: 'gateway' }, action: 'action.failed', decision: 'allow', rule: a.rule, target, details: { error: e instanceof HttpError ? e.code : 'internal' } });
          throw e;
        }
        const final: Approval = { ...stored, status: result.ok ? 'executed' : 'failed', result: { status: result.status, ok: result.ok } };
        await deps.store.updateApproval(s.tenantId, a.id, 'approved', final);
        await audit({ tenantId: s.tenantId, actor: { type: 'system', id: 'gateway' }, action: result.ok ? 'action.executed' : 'action.failed', decision: 'allow', rule: a.rule, target, details: { status: result.status, approvedBy: s.userId, requestedBy: a.requestedBy.userId } });
        return { approval: publicApproval(final), result: { status: result.status, ok: result.ok, body: result.body } };
      };

    const decideSchema = { onRequest: onSession('write'), schema: { body: { type: ['object', 'null'], additionalProperties: false, properties: { note: { type: 'string', maxLength: 500 } } } } };
    r.post<{ Params: { id: string }; Body: { note?: string } | undefined }>('/v1/approvals/:id/approve', decideSchema, decide('approve'));
    r.post<{ Params: { id: string }; Body: { note?: string } | undefined }>('/v1/approvals/:id/reject', decideSchema, decide('reject'));

    // ---------- element: audit ----------
    const requireAuditReader = async (s: Session) => {
      await requireElement(s, BUILTIN_ELEMENTS.audit, {});
      if (!auditReaders.has(s.role)) {
        await audit({ tenantId: s.tenantId, actor: userActor(s), action: 'access.denied', decision: 'deny', rule: 'policy:audit-readers', target: { element: BUILTIN_ELEMENTS.audit } });
        throw new HttpError(403, 'forbidden', 'Your role may not read the audit log.', { rule: 'policy:audit-readers' });
      }
    };

    r.get<{ Querystring: { after?: string; limit?: string } }>('/v1/audit', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      await requireAuditReader(s);
      const after = Number(req.query.after ?? '0');
      const lim = Math.min(Math.max(Number(req.query.limit ?? '100'), 1), 500);
      if (!Number.isInteger(after) || after < 0 || !Number.isInteger(lim)) throw new HttpError(400, 'bad_request', 'after and limit must be integers.');
      return { entries: await deps.store.listAudit(s.tenantId, { afterSeq: after, limit: lim }) };
    });

    r.get('/v1/audit/verify', { onRequest: onSession('read') }, async (req) => {
      const s = sessionOf(req);
      await requireAuditReader(s);
      const all: AuditEntry[] = [];
      for (;;) {
        const page = await deps.store.listAudit(s.tenantId, { afterSeq: all.at(-1)?.seq ?? 0, limit: 1000 });
        all.push(...page);
        if (page.length < 1000) break;
      }
      return verifyChain(all, s.tenantId);
    });
  });

  app.addHook('onClose', async () => {
    for (const c of clients.values()) c.close();
  });

  return app;
}
