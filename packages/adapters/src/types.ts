// Bring-your-own-stack adapter interfaces. Facet never stores users, roles, permissions or flags: it asks
// the company's existing systems through these interfaces on every render and every action.

/** Who is acting, as the company's identity and policy systems say right now. */
export interface Principal {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly string[];
  /** ABAC attributes (department, region…). Opaque to Facet except where a manifest condition reads them. */
  readonly attributes: Readonly<Record<string, string>>;
  /**
   * Set when an AI agent acts for this person: the client named by the token's delegation (`act`, RFC
   * 8693), e.g. the MCP client an employee connected. Cordon gives an agent less than its person.
   */
  readonly agent?: string;
  /** Display only: the person's name and the agent's registered name, from the token. Never used to decide. */
  readonly name?: string;
  readonly agentName?: string;
}

export class AuthError extends Error {}

/**
 * How fresh an answer must be. The Render Gate allows a short cache; the Action Gate always passes
 * `bypassCache: true`, so a role or flag taken away applies to the very next click.
 */
export interface Freshness {
  readonly bypassCache?: boolean;
}

/** A decision, with the rule that made it when the policy engine names one. */
export interface Decision {
  readonly allow: boolean;
  readonly reason?: string;
  readonly ruleCode?: string;
}

/** The company's IdP and policy engine (Okta / Auth0 + Permit / OPA / Cerbos, or their own). */
export interface AuthAdapter {
  /** Verifies the end user's token and resolves their current roles and attributes. Throws AuthError. */
  verify(token: string): Promise<Principal>;
  /** RBAC/ABAC decision for one permission, optionally on one resource. */
  check(principal: Principal, permission: string, resource?: { readonly type: string; readonly id: string }, opts?: Freshness): Promise<Decision>;
}

/** The company's feature-flag service (LaunchDarkly, Statsig, Unleash, their own). */
export interface FlagsAdapter {
  evaluate(subject: { readonly tenantId: string; readonly userId: string; readonly roles?: readonly string[] }, keys: readonly string[], opts?: Freshness): Promise<Readonly<Record<string, boolean>>>;
  /** Called when the flag service's configuration changes (so open screens can be refreshed). Returns an unsubscribe. */
  onChange?(listener: () => void): () => void;
}

export interface BackendContext {
  readonly tenantId: string;
  readonly userId: string;
  /** The AI agent acting for the user, if any. */
  readonly agent?: string;
  /** Links the call to Cordon's activity log: the render id, the capability id or the approval id. */
  readonly requestId?: string;
  /** Writes only: the same key for the same action, so the backend can refuse to run it twice. */
  readonly idempotencyKey?: string;
}

export interface BackendResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

export class BackendError extends Error {
  constructor(readonly code: 'unknown_op' | 'not_found' | 'unavailable' | 'bad_response', message: string) {
    super(message);
  }
}

export interface ReadOptions {
  /**
   * Only these fields are needed (dot paths from each record). A GraphQL backend asks for just these; any
   * other backend may ignore it, since the caller keeps only these fields either way.
   */
  readonly fields?: readonly string[];
}

/** The company's existing business logic: REST or MCP endpoints, called by operation name. */
export interface BackendAdapter {
  /** A read op. Returns a list (array) or one record (object); throws BackendError('not_found'). */
  read(op: string, params: Readonly<Record<string, string>>, ctx: BackendContext, opts?: ReadOptions): Promise<unknown>;
  /** A write op. Business errors come back as `ok: false`, never thrown. */
  execute(op: string, input: Readonly<Record<string, unknown>>, ctx: BackendContext): Promise<BackendResult>;
}
