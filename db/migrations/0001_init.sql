-- M0 baseline schema. Every tenant-owned table carries tenant_id and is queried
-- only with the tenant id from the signed session (enforced in code from M3).

CREATE TABLE tenants (
  id             uuid PRIMARY KEY,
  name           text NOT NULL,
  -- Data residency tag from day one (CLAUDE.md, Scale). POC runs one region.
  data_residency text NOT NULL DEFAULT 'eu-west' CHECK (data_residency ~ '^[a-z]{2}-[a-z]+$'),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Defence in depth: row-level security on tenant-owned tables, keyed by a
-- per-transaction setting the gateway sets from the verified session.
-- Tables arrive in later milestones; this function is the shared predicate.
CREATE FUNCTION current_tenant() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('facet.tenant_id', true), '')::uuid $$;
