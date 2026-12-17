/**
 * Upstreams Facet can sit in front of. Each entry records the upstream's OWN rate limit and
 * where that number comes from, so the limit Facet enforces can be audited against the source.
 * The gateway (M3) reads this; secrets are never stored here, only the env var names.
 */
import { SlidingWindowLimiter } from './limiter';

export type UpstreamAuth =
  /** Static bearer key per tenant: `Authorization: Bearer <key>`. */
  | { type: 'bearer'; secretEnv: string }
  /** Static token: `Authorization: Token <key>` (Django REST framework). */
  | { type: 'token'; secretEnv: string }
  /** Basic credentials exchanged for a short-lived JWT, refreshed before expiry. */
  | { type: 'jwt-login'; loginPath: string; usernameEnv: string; passwordEnv: string; tokenTtlSeconds: number };

export interface UpstreamRateLimit {
  limit: number;
  windowMs: number;
  /**
   * Who shares the budget on the upstream side.
   * - per-credential: each tenant credential has its own budget.
   * - per-client-ip: the upstream counts by source address, so every tenant behind one gateway
   *   egress address shares a single budget.
   * - per-server: one budget for the whole upstream instance.
   */
  scope: 'per-credential' | 'per-client-ip' | 'per-server';
  /** `published`: the upstream documents the limit. `measured`: it publishes none (or none for
   * this traffic), so the number comes from a load measurement with headroom (docs/upstreams.md). */
  basis: 'published' | 'measured';
  /** Where the number comes from: a doc URL, source file or measurement, quoted in docs/upstreams.md. */
  source: string;
  /** Requests in flight at once, when latency degrades with concurrency before the rate limit. */
  maxConcurrent?: number;
}

export interface UpstreamConfig {
  id: string;
  name: string;
  /** "fictional" demo vendor, or a real open-source product run locally. */
  kind: 'fictional' | 'open-source';
  baseUrlEnv: string;
  defaultBaseUrl: string;
  /** Spec in specs/, relative to the repo root. */
  spec: string;
  auth: UpstreamAuth;
  rateLimit: UpstreamRateLimit;
  /** TLS: self-signed in local docker setups. Never disable verification; pin the CA instead. */
  caFileEnv?: string;
}

export const upstreams = {
  halvard: {
    id: 'halvard',
    name: 'Halvard Security (fictional)',
    kind: 'fictional',
    baseUrlEnv: 'HALVARD_URL',
    defaultBaseUrl: 'http://127.0.0.1:4200',
    spec: 'specs/halvard.json',
    auth: { type: 'bearer', secretEnv: 'HALVARD_API_KEY' },
    rateLimit: {
      limit: 600,
      windowMs: 60_000,
      scope: 'per-credential',
      basis: 'published',
      source: 'specs/halvard.json info.description',
    },
  },
  wazuh: {
    id: 'wazuh',
    name: 'Wazuh server API 5.0.0',
    kind: 'open-source',
    baseUrlEnv: 'WAZUH_URL',
    defaultBaseUrl: 'https://127.0.0.1:55000',
    // JSON derived from the verbatim YAML, which is not valid YAML 1.2 (specs/README.md).
    spec: 'specs/wazuh-5.0.0.json',
    auth: {
      type: 'jwt-login',
      loginPath: '/security/user/authenticate?raw=true',
      usernameEnv: 'WAZUH_API_USER',
      passwordEnv: 'WAZUH_API_PASSWORD',
      // Wazuh default auth_token_exp_timeout.
      tokenTtlSeconds: 900,
    },
    rateLimit: {
      // access.max_request_per_minute default; counted per client address in a fixed 60 s window.
      limit: 300,
      windowMs: 60_000,
      scope: 'per-client-ip',
      basis: 'published',
      source: 'wazuh/wazuh v5.0.0 api/api/configuration.py (access.max_request_per_minute) and api/api/middlewares.py',
    },
    caFileEnv: 'WAZUH_CA_FILE',
  },
  defectdojo: {
    id: 'defectdojo',
    name: 'DefectDojo 3.6.100',
    kind: 'open-source',
    baseUrlEnv: 'DEFECTDOJO_URL',
    defaultBaseUrl: 'http://127.0.0.1:8080',
    spec: 'specs/defectdojo-3.6.100.json',
    auth: { type: 'token', secretEnv: 'DEFECTDOJO_API_TOKEN' },
    rateLimit: {
      // No API throttling by default. Measured ~17 req/s sustainable (p95 within 2x of one client)
      // on a 4 vCPU host; half of that, rounded down. Re-measure per deployment.
      limit: 500,
      windowMs: 60_000,
      scope: 'per-server',
      basis: 'measured',
      source: 'apps/real-targets/scripts/measure-defectdojo.ts, 2026-12-17 (docs/upstreams.md)',
      maxConcurrent: 4,
    },
  },
} satisfies Record<string, UpstreamConfig>;

export type UpstreamId = keyof typeof upstreams;

/** One limiter per upstream budget. Per-credential budgets get one limiter per credential. */
export function createLimiter(cfg: UpstreamConfig, opts: { safetyMargin?: number; maxQueue?: number } = {}): SlidingWindowLimiter {
  return new SlidingWindowLimiter({
    upstream: cfg.id,
    limit: cfg.rateLimit.limit,
    windowMs: cfg.rateLimit.windowMs,
    ...opts,
  });
}
