// Facet's HTTP surface. The agent-facing routes (/v1/*) take the end user's own token (issued by the
// company's IdP) and expose only the two gates and approvals. There is no route that forwards an
// arbitrary backend operation: the only way to an action is a capability minted by the Render Gate.
// The /demo/* routes drive the live harness and exist only when a Demo is passed in.
import { createHash, timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { AdminReads, Engine, AuditEntry, GovernanceResult, LatencyBook, ManifestGovernance, WidgetCheckReport, WidgetChecks } from '@facet/engine';
import type { Demo } from './demo';
import type { StackView } from './stack';
import { addDraftWidget, apiRecords } from '@facet/manifest';

export interface ProxyOptions {
  readonly engine: Engine;
  readonly demo?: Demo;
  /** Manifest change requests: propose, approve with four eyes, roll back. Absent: no admin routes. */
  readonly governance?: ManifestGovernance;
  /** The admin console's reads (audit log, verification, what a person saw), with the admin's own IdP token. */
  readonly adminReads?: AdminReads;
  /** Where render times go, for the admin console's overview (Cordon's own time, backend excluded). */
  readonly latency?: LatencyBook;
  /** What the extract command's check found for each lifted widget: sent by whoever ships it, read in the console. */
  readonly widgetChecks?: WidgetChecks;
  /** The vendor's setup as one picture (the console's Stack page), and as a stack file to download. */
  readonly stack?: { readonly view: () => StackView; readonly file: () => string };
  /** The company API's OpenAPI document, parsed: the console drafts widgets from it. */
  readonly apiSpec?: unknown;
  readonly allowedOrigins?: readonly string[];
  /** true: log to stdout. A stream: log there (tests). */
  readonly logger?: boolean | { readonly stream: { write(line: string): void } };
  /**
   * A shared secret for POST /v1/changes, the hook an IdP or policy pipeline calls when roles or policy
   * change outside Cordon. Absent: the route does not exist. At least 32 characters.
   */
  readonly changesHookSecret?: string;
  /**
   * Requests per minute per caller (the bearer token, or the address when there is none), on this
   * instance. Actions get their own, lower limit. false turns limiting off (tests). Defaults: 600 / 60.
   */
  readonly rateLimit?: false | { readonly perMinute?: number; readonly actionsPerMinute?: number };
  /** Behind a load balancer: true, or the trusted proxy addresses, so the caller's address is the real one. */
  readonly trustProxy?: boolean | string;
}

export const DEFAULT_RATE_LIMIT_PER_MINUTE = 600;
export const DEFAULT_ACTION_RATE_LIMIT_PER_MINUTE = 60;

/**
 * Log lines carry the method, the route and the status, never a header, a query string, a body or the
 * caller's address: tokens, record ids and personal data stay out of the logs.
 */
export const LOGGER_OPTIONS = {
  redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-cordon-signature"]'], censor: '[redacted]' },
  serializers: {
    req: (req: FastifyRequest) => ({ id: req.id, method: req.method, route: req.routeOptions.url ?? req.url.split('?')[0] ?? '' }),
    res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode ?? 0 }),
  },
};

const digest = (s: string) => createHash('sha256').update(s).digest();
const sameSecret = (given: string, expected: string) => timingSafeEqual(digest(given), digest(expected));

/** The key a caller is counted under: a hash of its token (one user session), or its address. */
const callerKey = (req: FastifyRequest): string => {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  return token === undefined ? `ip:${req.ip}` : `t:${createHash('sha256').update(token).digest('base64url').slice(0, 22)}`;
};

const bearer = (req: FastifyRequest): string | undefined => /^Bearer ([\x21-\x7e]{1,4096})$/.exec(req.headers.authorization ?? '')?.[1];
const surfaceOf = (req: FastifyRequest): string => {
  const s = req.headers['x-facet-surface'];
  return typeof s === 'string' && /^[a-z][a-z0-9-]{0,19}$/.test(s) ? s : 'http';
};
const unauthorized = (reply: FastifyReply) => reply.code(401).send({ error: 'unauthorized', reason: 'Sign in again.' });

export async function buildProxy(o: ProxyOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: o.logger === true ? LOGGER_OPTIONS : typeof o.logger === 'object' ? { ...LOGGER_OPTIONS, stream: o.logger.stream } : false, bodyLimit: 64 * 1024, trustProxy: o.trustProxy ?? false });
  const limits = o.rateLimit === false ? undefined : { perMinute: o.rateLimit?.perMinute ?? DEFAULT_RATE_LIMIT_PER_MINUTE, actionsPerMinute: o.rateLimit?.actionsPerMinute ?? DEFAULT_ACTION_RATE_LIMIT_PER_MINUTE };
  if (limits !== undefined) {
    await app.register(rateLimit, {
      global: true,
      max: limits.perMinute,
      timeWindow: 60_000,
      keyGenerator: callerKey,
      // Health checks and the public keys are for load balancers and verifiers, not callers.
      allowList: (req) => req.url === '/healthz' || req.url === '/readyz' || req.url === '/.well-known/jwks.json',
      errorResponseBuilder: (_req, ctx) => ({ statusCode: 429, error: 'rate_limited', reason: `Too many requests. Try again in ${String(Math.ceil(ctx.ttl / 1000))} s.` }),
    });
  }
  await app.register(cors, { origin: [...(o.allowedOrigins ?? [])], methods: ['GET', 'POST'], allowedHeaders: ['authorization', 'content-type', 'x-facet-surface'], exposedHeaders: ['content-disposition', 'x-cordon-chain-head', 'x-cordon-chain-count', 'x-cordon-chain-signature'] });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    // A route that sets its own (the console's pages, served from here) keeps it; every API answer gets these.
    if (!reply.hasHeader('content-security-policy')) reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    reply.removeHeader('x-powered-by');
  });

  app.get('/healthz', async () => ({ status: 'ok', service: 'facet-proxy' }));
  // The public keys capabilities and approvals are signed with, for anyone who wants to check them.
  app.get('/.well-known/jwks.json', async () => o.engine.jwks());
  app.get('/readyz', async () => ({ status: 'ready' }));

  // ---------- Render Gate ----------
  app.post<{ Body: { widget: string; params?: Record<string, string> } }>('/v1/render', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['widget'],
        properties: { widget: { type: 'string', maxLength: 60 }, params: { type: 'object', maxProperties: 10, additionalProperties: { type: 'string', maxLength: 200 } } },
      },
    },
  }, async (req, reply) => {
    const token = bearer(req);
    if (token === undefined) return unauthorized(reply);
    // The widget name only selects a manifest entry (unknown names render "unavailable"); no template is loaded.
    // nosemgrep: javascript.express.security.audit.res-render-injection.res-render-injection
    const r = await o.engine.render({ token, widget: req.body.widget, params: req.body.params ?? {}, surface: surfaceOf(req) });
    if (!r.ok) {
      if (r.status === 429) return reply.code(429).header('retry-after', String(r.retryAfterSeconds ?? 60)).send({ error: 'rate_limited', reason: r.reason });
      return unauthorized(reply);
    }
    o.latency?.record(r.timing.totalMs - r.timing.backendMs);
    return { payload: r.payload, timing: r.timing, auditSeq: r.auditSeq };
  });

  // ---------- Context reads: a lifted page's background settings, only the fields the manifest lists ----------
  app.post<{ Body: { key: string; params?: Record<string, string>; widget?: string } }>('/v1/context', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['key'],
        properties: {
          key: { type: 'string', maxLength: 60 }, widget: { type: 'string', maxLength: 60 },
          params: { type: 'object', maxProperties: 10, additionalProperties: { type: 'string', maxLength: 200 } },
        },
      },
    },
  }, async (req, reply) => {
    const token = bearer(req);
    if (token === undefined) return unauthorized(reply);
    const r = await o.engine.readContext({ token, key: req.body.key, params: req.body.params ?? {}, widget: req.body.widget, surface: surfaceOf(req) });
    if (!r.ok) {
      if (r.status === 429) return reply.code(429).header('retry-after', String(r.retryAfterSeconds ?? 60)).send({ error: 'rate_limited', reason: r.reason });
      return unauthorized(reply);
    }
    return reply.code(r.status).send(r.status === 200 && 'data' in r ? { data: r.data, auditSeq: r.auditSeq } : { error: 'unavailable', reason: 'reason' in r ? r.reason : '', auditSeq: r.auditSeq });
  });

  // ---------- Action Gate ----------
  app.post<{ Body: { capability: string; input?: unknown; lifted?: boolean } }>('/v1/actions', {
    ...(limits === undefined ? {} : { config: { rateLimit: { max: limits.actionsPerMinute, timeWindow: 60_000, keyGenerator: (req: FastifyRequest) => `act:${callerKey(req)}` } } }),
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['capability'],
        // `lifted` only ever adds an approval (see ActRequest), so any caller may set it.
        properties: { capability: { type: 'string', maxLength: 4096 }, input: { type: 'object', maxProperties: 20 }, lifted: { type: 'boolean' } },
      },
    },
    // A malformed body (say, a backend op named directly) is still an attempt: the engine refuses it and logs it.
    attachValidation: true,
  }, async (req, reply) => {
    const token = bearer(req);
    if (token === undefined) return unauthorized(reply);
    const valid = req.validationError === undefined;
    const r = await o.engine.act({ token, capability: valid ? req.body.capability : '', input: valid ? (req.body.input ?? {}) : {}, surface: surfaceOf(req), lifted: valid && req.body.lifted === true });
    const { status, ...body } = r;
    return reply.code(status).send(body);
  });

  // ---------- change feed: open screens re-render when flags, policy or the manifest change ----------
  app.get('/v1/changes', async (req, reply) => {
    const token = bearer(req);
    if (token === undefined) return unauthorized(reply);
    const r = await o.engine.changeVersion(token);
    return r.ok ? { version: r.version } : unauthorized(reply);
  });
  if (o.changesHookSecret !== undefined) {
    if (o.changesHookSecret.length < 32) throw new Error('changesHookSecret must be at least 32 characters');
    const secret = o.changesHookSecret;
    // Roles changed in the IdP, or a new policy bundle: every instance re-renders that tenant's screens.
    app.post<{ Body: { reason: 'policy' | 'flags'; tenant?: string } }>('/v1/changes', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { enum: ['policy', 'flags'] }, tenant: { type: 'string', pattern: '^[A-Za-z0-9._:@-]{1,128}$' } } } },
    }, async (req, reply) => {
      const given = bearer(req);
      if (given === undefined || !sameSecret(given, secret)) return reply.code(401).send({ error: 'unauthorized' });
      o.engine.notifyChange(req.body.reason, req.body.tenant);
      return reply.code(202).send({ accepted: true });
    });
  }
  app.get('/v1/changes/stream', async (req, reply) => {
    const token = bearer(req);
    if (token === undefined) return unauthorized(reply);
    const first = await o.engine.changeVersion(token);
    if (!first.ok) return unauthorized(reply);
    reply.hijack();
    const set = Object.fromEntries(Object.entries(reply.getHeaders()).filter((e): e is [string, string | number | string[]] => e[1] !== undefined));
    reply.raw.writeHead(200, { ...set, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    reply.raw.write(`data: ${JSON.stringify({ version: first.version })}\n\n`);
    const off = o.engine.onChange((e) => {
      if (e.tenantId !== undefined && e.tenantId !== first.tenantId) return;
      // The version is re-read with the same token, so an expired token ends the stream.
      void o.engine.changeVersion(token).then((v) => {
        if (v.ok) reply.raw.write(`data: ${JSON.stringify({ version: v.version, reason: e.reason })}\n\n`);
        else reply.raw.end();
      });
    });
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      off();
    });
    return reply;
  });

  // ---------- manifest governance: the admin's own token, propose → approve (four eyes) → rollback ----------
  if (o.governance !== undefined) {
    const gov = o.governance;
    const send = <T>(reply: FastifyReply, r: GovernanceResult<T>, ok: (v: T) => unknown, okStatus = 200) =>
      r.ok ? reply.code(okStatus).send(ok(r.value)) : reply.code(r.status).send({ error: r.reason, ...(r.problems === undefined ? {} : { problems: r.problems }) });
    const ID = { type: 'string', pattern: '^[a-f0-9-]{36}$' };
    const HASH = { type: 'string', pattern: '^[a-f0-9]{64}$' };
    app.get('/v1/admin/manifest', async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      return send(reply, await gov.list(token), (v) => v);
    });
    app.get<{ Params: { hash: string } }>('/v1/admin/manifest/versions/:hash', { schema: { params: { type: 'object', properties: { hash: HASH } } } }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await gov.text(token, req.params.hash);
      return r.ok ? reply.type('text/plain; charset=utf-8').send(r.value) : reply.code(r.status).send({ error: r.reason });
    });
    app.post<{ Body: { text: string; note?: string } }>('/v1/admin/manifest/proposals', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', maxLength: 60_000 }, note: { type: 'string', maxLength: 500 } } } },
    }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      return send(reply, await gov.propose(token, req.body.text, req.body.note ?? ''), (v) => v, 201);
    });
    for (const verdict of ['approve', 'reject'] as const) {
      app.post<{ Params: { id: string }; Body: { reason?: string } | undefined }>(`/v1/admin/manifest/proposals/:id/${verdict}`, {
        schema: { params: { type: 'object', properties: { id: ID } }, body: { type: ['object', 'null'], additionalProperties: false, properties: { reason: { type: 'string', maxLength: 500 } } } },
      }, async (req, reply) => {
        const token = bearer(req);
        if (token === undefined) return unauthorized(reply);
        return send(reply, await gov.decide(token, req.params.id, verdict, req.body?.reason), (v) => v);
      });
    }
    app.post<{ Body: { hash: string } }>('/v1/admin/manifest/rollback', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['hash'], properties: { hash: HASH } } },
    }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      return send(reply, await gov.rollback(token, req.body.hash), (v) => v);
    });
  }

  // ---------- admin console: who am I, the audit log, what a person saw ----------
  if (o.adminReads !== undefined) {
    const admin = o.adminReads;
    const fail = (reply: FastifyReply, r: { status: number; reason: string }) => reply.code(r.status).send({ error: r.reason });
    const TENANT_Q = { type: 'string', pattern: '^[A-Za-z0-9._:@-]{1,128}$' };
    app.get('/v1/admin/me', async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await admin.me(token);
      return r.ok ? r.value : fail(reply, r);
    });
    app.get<{ Querystring: { tenant?: string; before?: number; limit?: number } }>('/v1/admin/audit', {
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { tenant: TENANT_Q, before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 500 } } } },
    }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await admin.audit(token, req.query);
      return r.ok ? r.value : fail(reply, r);
    });
    app.get<{ Querystring: { tenant?: string; format?: 'ndjson' | 'csv' } }>('/v1/admin/audit/export', {
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { tenant: TENANT_Q, format: { type: 'string', enum: ['ndjson', 'csv'] } } } },
    }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await admin.exportAudit(token, { ...(req.query.tenant === undefined ? {} : { tenant: req.query.tenant }), format: req.query.format ?? 'ndjson' });
      if (!r.ok) return fail(reply, r);
      reply.header('content-disposition', `attachment; filename="${r.value.filename}"`);
      reply.header('x-cordon-chain-head', r.value.head.hash);
      reply.header('x-cordon-chain-count', String(r.value.head.count));
      if (r.value.head.signature !== undefined) reply.header('x-cordon-chain-signature', r.value.head.signature);
      return reply.type(r.value.contentType).send(r.value.body);
    });
    app.get<{ Querystring: { tenant?: string } }>('/v1/admin/overview', {
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { tenant: TENANT_Q } } },
    }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await admin.overview(token, req.query);
      return r.ok ? r.value : fail(reply, r);
    });
    app.get('/v1/admin/health', async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await admin.health(token);
      return r.ok ? r.value : fail(reply, r);
    });
    // The setup holds addresses and names, no secrets, but only the vendor's own admins read it: not a
    // customer's admin, who reads their own company's numbers here.
    const stack = o.stack;
    if (stack !== undefined) {
      const anyAdmin = async (token: string) => {
        const me = await admin.me(token);
        if (!me.ok) return me;
        const c = me.value.can;
        return c.readAllTenants || c.propose || c.approve ? me : { ok: false as const, status: 403, reason: "Only the vendor's admins read the setup." };
      };
      app.get('/v1/admin/stack', async (req, reply) => {
        const token = bearer(req);
        if (token === undefined) return unauthorized(reply);
        const a = await anyAdmin(token);
        return a.ok ? stack.view() : fail(reply, a);
      });
      app.get('/v1/admin/stack/file', async (req, reply) => {
        const token = bearer(req);
        if (token === undefined) return unauthorized(reply);
        const a = await anyAdmin(token);
        if (!a.ok) return fail(reply, a);
        reply.header('content-disposition', 'attachment; filename="cordon.yaml"');
        return reply.type('text/yaml; charset=utf-8').send(stack.file());
      });
    }
    // Connecting a widget: what the API offers, and the rules with one of its records added as a draft that
    // the admin then proposes (a second admin approves it, as any change).
    const spec = o.apiSpec;
    const gov = o.governance;
    if (spec !== undefined && gov !== undefined) {
      const proposer = async (token: string) => {
        const me = await admin.me(token);
        if (!me.ok) return me;
        return me.value.can.propose ? me : { ok: false as const, status: 403, reason: 'Only an admin who may propose rule changes drafts a widget.' };
      };
      app.get('/v1/admin/api/records', async (req, reply) => {
        const token = bearer(req);
        if (token === undefined) return unauthorized(reply);
        const a = await proposer(token);
        if (!a.ok) return fail(reply, a);
        return { records: apiRecords(spec, (await gov.current()).text) };
      });
      app.post<{ Body: { record: string } }>('/v1/admin/api/draft-widget', {
        schema: { body: { type: 'object', additionalProperties: false, required: ['record'], properties: { record: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,63}$' } } } },
      }, async (req, reply) => {
        const token = bearer(req);
        if (token === undefined) return unauthorized(reply);
        const a = await proposer(token);
        if (!a.ok) return fail(reply, a);
        try {
          return addDraftWidget((await gov.current()).text, spec, req.body.record);
        } catch (e) {
          return reply.code(400).send({ error: e instanceof Error ? e.message : 'The draft failed.' });
        }
      });
    }
    app.get('/v1/admin/policy', async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await admin.policy(token);
      return r.ok ? r.value : fail(reply, r);
    });
    app.get<{ Params: { seq: number }; Querystring: { tenant?: string } }>('/v1/admin/audit/:seq/snapshot', {
      schema: { params: { type: 'object', properties: { seq: { type: 'integer', minimum: 1 } } }, querystring: { type: 'object', additionalProperties: false, properties: { tenant: TENANT_Q } } },
    }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await admin.snapshot(token, { seq: req.params.seq, ...(req.query.tenant === undefined ? {} : { tenant: req.query.tenant }) });
      return r.ok ? r.value : fail(reply, r);
    });
  }

  // ---------- widget checks: the extract command's report per lifted widget ----------
  if (o.widgetChecks !== undefined) {
    const wc = o.widgetChecks;
    const str = (max: number) => ({ type: 'string', maxLength: max });
    const strs = (max: number, items = 200) => ({ type: 'array', maxItems: items, items: str(max) });
    const REPORT = {
      type: 'object', additionalProperties: false, required: ['widget', 'bytes', 'router', 'rendered', 'calls', 'buttons', 'blocked', 'escaped', 'hostUse', 'findings', 'passed'],
      properties: {
        widget: { type: 'string', minLength: 1, maxLength: 120 },
        bytes: { type: 'integer', minimum: 0 },
        router: str(60),
        rendered: { type: 'object', additionalProperties: false, required: ['text', 'errors'], properties: { text: { type: 'integer', minimum: 0 }, errors: strs(1000, 50) } },
        calls: {
          type: 'array', maxItems: 200,
          items: {
            type: 'object', additionalProperties: false, required: ['call', 'usedBy', 'answer', 'status'],
            properties: { call: str(500), operationId: str(200), usedBy: strs(200, 50), answer: { type: 'string', enum: ['sample', 'no-sample', 'unmapped'] }, status: { type: 'integer' } },
          },
        },
        buttons: {
          type: 'array', maxItems: 50,
          items: { type: 'object', additionalProperties: false, required: ['label', 'calls', 'errors', 'blocked'], properties: { label: str(200), calls: strs(500, 50), errors: strs(1000, 50), blocked: strs(1000, 50) } },
        },
        blocked: strs(1000), escaped: strs(1000), hostUse: strs(500),
        findings: {
          type: 'array', maxItems: 300,
          items: {
            type: 'object', additionalProperties: false, required: ['level', 'area', 'message'],
            properties: { level: { type: 'string', enum: ['fail', 'warn', 'ok'] }, area: { type: 'string', enum: ['render', 'data', 'button', 'network', 'host', 'fit'] }, message: str(1000) },
          },
        },
        passed: { type: 'boolean' },
      },
    };
    app.post<{ Body: { report: WidgetCheckReport; source?: string } }>('/v1/admin/widget-checks', {
      bodyLimit: 512 * 1024,
      schema: { body: { type: 'object', additionalProperties: false, required: ['report'], properties: { report: REPORT, source: str(120) } } },
    }, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await wc.record(token, req.body.report, req.body.source ?? '');
      return r.ok ? reply.code(201).send({ hash: r.value.hash, at: r.value.at, passed: r.value.report.passed }) : reply.code(r.status).send({ error: r.reason });
    });
    app.get('/v1/admin/widget-checks', async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      const r = await wc.list(token);
      return r.ok ? r.value : reply.code(r.status).send({ error: r.reason });
    });
  }

  // ---------- approvals ----------
  app.get('/v1/approvals', async (req, reply) => {
    const token = bearer(req);
    if (token === undefined) return unauthorized(reply);
    const r = await o.engine.listApprovals(token);
    if (!r.ok) return unauthorized(reply);
    return { approvals: r.approvals.map(({ signature: _s, requestHash: _h, ...a }) => a) };
  });
  for (const verdict of ['approve', 'reject'] as const) {
    app.post<{ Params: { id: string } }>(`/v1/approvals/:id/${verdict}`, async (req, reply) => {
      const token = bearer(req);
      if (token === undefined) return unauthorized(reply);
      if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return reply.code(404).send({ outcome: 'blocked', rule: 'approval:not-found', reason: 'No such approval request.' });
      const r = await o.engine.decide(token, req.params.id, verdict, surfaceOf(req));
      const { status, ...body } = r;
      return reply.code(status).send(body);
    });
  }

  if (o.demo !== undefined) registerDemo(app, o.engine, o.demo);
  return app;
}

// ---------- demo harness controls (local only) ----------
function registerDemo(app: FastifyInstance, engine: Engine, demo: Demo): void {
  const TENANT = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,39}$' } as const;
  app.get('/demo/state', async () => demo.state());
  app.post<{ Body: { userId: string } }>('/demo/token', { schema: { body: { type: 'object', additionalProperties: false, required: ['userId'], properties: { userId: { type: 'string', maxLength: 100 } } } } }, async (req, reply) => {
    try {
      return { token: await demo.tokenFor(req.body.userId) };
    } catch {
      return reply.code(404).send({ error: 'unknown user' });
    }
  });
  app.post<{ Body: { userId: string; roles: string[] } }>('/demo/roles', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['userId', 'roles'], properties: { userId: { type: 'string', maxLength: 100 }, roles: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 40 } } } } },
  }, async (req) => {
    demo.setRoles(req.body.userId, req.body.roles);
    return demo.state();
  });
  app.post<{ Body: { tenant: string; flag: string; value: boolean } }>('/demo/flags', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['tenant', 'flag', 'value'], properties: { tenant: TENANT, flag: { type: 'string', maxLength: 60 }, value: { type: 'boolean' } } } },
  }, async (req) => {
    await demo.setFlag(req.body.tenant, req.body.flag, req.body.value);
    return demo.state();
  });
  app.get<{ Querystring: { tenant: string } }>('/demo/flags/effective', { schema: { querystring: { type: 'object', required: ['tenant'], properties: { tenant: TENANT } } } }, async (req) => demo.effectiveFlags(req.query.tenant));
  app.post('/demo/reset', async () => {
    await demo.reset();
    return demo.state();
  });
  app.get('/demo/openapi', async (_req, reply) => (demo.openapiText === undefined ? reply.code(404).send({ error: 'no OpenAPI file' }) : reply.type('text/plain; charset=utf-8').send(demo.openapiText)));
  app.get('/demo/manifest', async (_req, reply) => reply.type('text/plain; charset=utf-8').send(demo.manifestText()));
  app.get<{ Querystring: { tenant: string } }>('/demo/audit', { schema: { querystring: { type: 'object', required: ['tenant'], properties: { tenant: TENANT } } } }, async (req) => ({
    entries: await engine.audit(req.query.tenant),
    verify: await engine.verify(req.query.tenant),
  }));
  app.get<{ Params: { hash: string } }>('/demo/snapshot/:hash', async (req, reply) => {
    if (!/^[0-9a-f]{64}$/.test(req.params.hash)) return reply.code(404).send({ error: 'not found' });
    const s = await engine.snapshot(req.params.hash);
    return s === undefined ? reply.code(404).send({ error: 'not found' }) : s;
  });
  app.post<{ Body: { tenant: string; seq: number } }>('/demo/tamper', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['tenant', 'seq'], properties: { tenant: TENANT, seq: { type: 'integer', minimum: 1 } } } },
  }, async (req) => ({ tampered: demo.tamper(req.body.tenant, req.body.seq), verify: await engine.verify(req.body.tenant) }));
  app.get('/demo/audit/stream', (req, reply) => {
    reply.hijack();
    // CORS headers come from @fastify/cors (allowlisted origins), set on the reply before it was hijacked.
    const set = Object.fromEntries(Object.entries(reply.getHeaders()).filter((e): e is [string, string | number | string[]] => e[1] !== undefined));
    reply.raw.writeHead(200, { ...set, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    reply.raw.write(': connected\n\n');
    const off = demo.subscribe((e: AuditEntry) => reply.raw.write(`data: ${JSON.stringify({ tenantId: e.tenantId, seq: e.seq })}\n\n`));
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      off();
    });
  });
}
