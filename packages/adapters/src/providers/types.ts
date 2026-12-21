// The three seams to the company's own stack, as small provider interfaces. Each has a demo
// implementation (the mocked company, the default) and real ones chosen by configuration. Every real
// one fails closed: a timeout, a network error or an answer it cannot read denies (policy) or is false
// (flags), and a token it cannot verify is refused (identity).

export interface VerifiedIdentity {
  /** The user's stable id (`sub`). */
  readonly sub: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly email?: string;
  /** How people know this person ("Sam Reyes"), for display only; never used to decide. */
  readonly name?: string;
  /** Claims the company chose to expose to manifest conditions and policy (department, region…). */
  readonly claims: Readonly<Record<string, string>>;
  /** An AI agent acting for this person (the token carries an `act` claim, RFC 8693): the client it names. */
  readonly agent?: string;
  /** The agent's name as it registered ("Claude"), for display only. */
  readonly agentName?: string;
}

export interface IdentityProvider {
  /** Verifies the end user's token. Throws AuthError for a missing, expired or invalid token. */
  verify(token: string): Promise<VerifiedIdentity>;
}

export interface EvalContext {
  readonly sub: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface CacheOptions {
  /** True on the Action Gate: ask live, never from a cache. */
  readonly bypassCache: boolean;
}

export interface FlagProvider {
  evaluate(key: string, ctx: EvalContext, opts: CacheOptions): Promise<boolean>;
  /** Called when the flag source changes, where the provider can tell. */
  onChange?(listener: () => void): () => void;
}

export interface PolicyRequest {
  readonly subject: { readonly id: string; readonly roles: readonly string[]; readonly email?: string; readonly claims: Readonly<Record<string, string>>; readonly agent?: string };
  readonly tenantId: string;
  /** The permission asked for, e.g. `refunds:create`. */
  readonly action: string;
  readonly resource?: { readonly type: string; readonly id: string };
  readonly context?: Readonly<Record<string, string | number | boolean>>;
}

export interface PolicyDecision {
  readonly allow: boolean;
  readonly reason?: string;
  readonly ruleCode?: string;
}

export interface PolicyProvider {
  authorize(req: PolicyRequest, opts: CacheOptions): Promise<PolicyDecision>;
}

/** Default time limit for a flag or policy call. */
export const DEFAULT_PROVIDER_TIMEOUT_MS = 150;
/** Default Render Gate cache lifetime. */
export const DEFAULT_RENDER_CACHE_TTL_MS = 15_000;
