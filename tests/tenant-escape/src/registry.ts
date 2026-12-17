import type { FastifyInstance } from 'fastify';

/** Two tenants every case runs with. Later milestones seed real data for both. */
export interface TenantFixture {
  tenantA: { id: string; session: string };
  tenantB: { id: string; session: string };
}

export interface TenantEscapeCase {
  /** Service name, as in services.ts. */
  service: string;
  /** Route key, "METHOD /path" exactly as Fastify registers it. */
  route: string;
  /** What tenant A tries to reach that belongs to tenant B. */
  description: string;
  /**
   * Performs the cross-tenant attempt and throws if it succeeded.
   * Must assert that no byte of tenant B's data appears in the response.
   */
  attempt: (app: FastifyInstance, fixture: TenantFixture) => Promise<void>;
}

/**
 * The suite. Empty in M0: there are no tenant-scoped routes yet.
 * Every milestone that adds a route must add its case here (or justify it in publicRoutes).
 */
export const cases: TenantEscapeCase[] = [];
