-- M0 baseline schema. Every tenant-owned table carries tenant_id and is queried
-- only with the tenant id from the signed session (enforced in code from M3).
-- Idempotent: the gateway's migration runner (M3) applies it to databases that
-- docker's initdb already initialised in M0-M2.

CREATE TABLE IF NOT EXISTS tenants (
  id             uuid PRIMARY KEY,
  name           text NOT NULL,
  -- Data residency tag from day one (CLAUDE.md, Scale). POC runs one region.
  data_residency text NOT NULL DEFAULT 'eu-west' CHECK (data_residency ~ '^[a-z]{2}-[a-z]+$'),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Defence in depth: row-level security on tenant-owned tables, keyed by a
-- per-transaction setting the gateway sets from the verified session.
CREATE OR REPLACE FUNCTION current_tenant() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('facet.tenant_id', true), '')::uuid $$;
