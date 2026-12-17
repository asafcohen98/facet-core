import type { FastifyInstance } from 'fastify';

export interface TenantCredential {
  /** Human-readable tenant name, for messages. */
  name: string;
  /** Headers that authenticate as this tenant. */
  headers: Record<string, string>;
}

/** Two tenants every case runs with: A attacks, B is the victim. */
export interface TenantFixture {
  a: TenantCredential;
  b: TenantCredential;
}

export interface TenantEscapeCase {
  /** Service name, as in services.ts. */
  service: string;
  /** Route key, "METHOD /path" exactly as Fastify registers it. HEAD is covered by its GET. */
  route: string;
  /** What tenant A tries to reach that belongs to tenant B. */
  description: string;
  /**
   * Performs the cross-tenant attempt and throws (via expect) if it succeeded.
   * Must assert that no byte of tenant B's data appears in the response,
   * and that B's state is unchanged after any write.
   */
  attempt: (app: FastifyInstance, tenants: TenantFixture) => Promise<void>;
}
