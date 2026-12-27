// What the broker keeps between steps: registered clients, sign-ins in progress, one-time codes and
// refresh tokens (stored by hash, never in clear). In memory here, for one broker instance; with
// CORDON_BROKER_STORE=postgres (store-postgres.ts) any number of instances share it.
export interface BrokerUser {
  readonly sub: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly email?: string;
  readonly name?: string;
}
export interface RegisteredClient {
  readonly clientId: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly createdAt: number;
  /** SHA-256 of the secret, for a client that registered as confidential; the secret itself is never stored. */
  readonly secretHash?: string;
}
export interface PendingAuthorization {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly state?: string;
  readonly csrf: string;
  readonly expiresAt: number;
}
export interface UpstreamRequest { readonly pending: PendingAuthorization; readonly verifier: string; readonly nonce: string; readonly expiresAt: number }
export interface IssuedCode { readonly clientId: string; readonly redirectUri: string; readonly codeChallenge: string; readonly resource: string; readonly user: BrokerUser; readonly expiresAt: number }
export interface RefreshGrant {
  readonly clientId: string; readonly user: BrokerUser; readonly resource: string; readonly family: string; readonly expiresAt: number;
  /** When the sign-in itself ends, however often it is refreshed: then the person signs in at the company IdP again. */
  readonly sessionEndsAt?: number;
}

export interface BrokerStore {
  /** False when the store is full. */
  putClient(c: RegisteredClient): Promise<boolean>;
  getClient(id: string): Promise<RegisteredClient | undefined>;
  putPending(id: string, p: PendingAuthorization): Promise<void>;
  /** Returns it once; a second take finds nothing. */
  takePending(id: string): Promise<PendingAuthorization | undefined>;
  putUpstream(state: string, u: UpstreamRequest): Promise<void>;
  takeUpstream(state: string): Promise<UpstreamRequest | undefined>;
  putCode(hash: string, c: IssuedCode): Promise<void>;
  takeCode(hash: string): Promise<IssuedCode | undefined>;
  putRefresh(hash: string, r: RefreshGrant): Promise<void>;
  takeRefresh(hash: string): Promise<RefreshGrant | undefined>;
  /** Called when a refresh token is used a second time: ends its whole sign-in. */
  revokeFamilyOf(hash: string): Promise<void>;
  familyRevoked(family: string): Promise<boolean>;
}

export function createMemoryBrokerStore(clock: () => number = Date.now, maxClients = 10_000): BrokerStore {
  const clients = new Map<string, RegisteredClient>();
  const pending = new Map<string, PendingAuthorization>();
  const upstream = new Map<string, UpstreamRequest>();
  const codes = new Map<string, IssuedCode>();
  const refresh = new Map<string, RefreshGrant>();
  /** Hashes of refresh tokens already used, with their family, so a replay can end the sign-in. */
  const used = new Map<string, { family: string; at: number }>();
  const revoked = new Set<string>();
  const sweep = () => {
    const t = clock();
    for (const m of [pending, upstream, codes, refresh] as Map<string, { expiresAt: number }>[]) for (const [k, v] of m) if (v.expiresAt < t) m.delete(k);
    for (const [k, v] of used) if (v.at < t - 30 * 24 * 3600_000) used.delete(k);
  };
  const take = <T>(m: Map<string, T>, k: string) => {
    const v = m.get(k);
    m.delete(k);
    return v;
  };
  return {
    async putClient(c) {
      sweep();
      if (clients.size >= maxClients) return false;
      clients.set(c.clientId, c);
      return true;
    },
    getClient: async (id) => clients.get(id),
    putPending: async (id, p) => void pending.set(id, p),
    takePending: async (id) => take(pending, id),
    putUpstream: async (s, u) => void upstream.set(s, u),
    takeUpstream: async (s) => take(upstream, s),
    putCode: async (h, c) => void codes.set(h, c),
    takeCode: async (h) => take(codes, h),
    putRefresh: async (h, r) => void refresh.set(h, r),
    async takeRefresh(h) {
      const r = take(refresh, h);
      if (r !== undefined) used.set(h, { family: r.family, at: clock() });
      return r;
    },
    async revokeFamilyOf(h) {
      const u = used.get(h);
      if (u === undefined) return;
      revoked.add(u.family);
      for (const [k, v] of refresh) if (v.family === u.family) refresh.delete(k);
    },
    familyRevoked: async (f) => revoked.has(f),
  };
}
