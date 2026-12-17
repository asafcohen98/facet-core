-- M3: vendors, tenant credentials, approvals and the hash-chained audit log.

CREATE TABLE vendors (
  id         uuid PRIMARY KEY,
  name       text NOT NULL,
  -- SHA-256 of the vendor's server key. The key itself is never stored.
  key_hash   text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tenants ADD COLUMN vendor_id uuid REFERENCES vendors(id);
CREATE INDEX tenants_vendor_idx ON tenants (vendor_id);

-- Upstream credentials, envelope-encrypted per tenant (see packages/gateway/src/core/kms.ts).
CREATE TABLE tenant_secrets (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  name       text NOT NULL,
  secret     jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, name)
);

CREATE TABLE approvals (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL,
  status     text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed', 'expired')),
  record     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX approvals_status_idx ON approvals (tenant_id, status, created_at DESC);

-- One chain per tenant. The head row serialises appends (SELECT ... FOR UPDATE).
CREATE TABLE audit_heads (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  seq       bigint NOT NULL,
  hash      text NOT NULL
);

CREATE TABLE audit_entries (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  seq       bigint NOT NULL,
  entry     jsonb NOT NULL,
  hash      text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);

-- Append-only: the application cannot change or remove history. (A database superuser still can;
-- that is what the hash chain detects.)
CREATE FUNCTION audit_entries_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit_entries is append-only'; END $$;
CREATE TRIGGER audit_entries_no_update BEFORE UPDATE OR DELETE ON audit_entries
  FOR EACH ROW EXECUTE FUNCTION audit_entries_append_only();

-- Row-level security on every tenant-owned table, forced so the table owner is bound too.
ALTER TABLE tenant_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_secrets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_secrets USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());

ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON approvals USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());

ALTER TABLE audit_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_heads USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());

ALTER TABLE audit_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_entries USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());

-- The gateway serves requests as facet_app: not the owner and not a superuser, so row-level
-- security always applies (superusers bypass it, even when forced). Only the grants it needs;
-- audit_entries gets no UPDATE or DELETE. Login and password are set by the migration runner from
-- the environment, never in this file. Provisioning (vendors, tenants, secrets) uses the admin role.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'facet_app') THEN
    CREATE ROLE facet_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO facet_app;
GRANT SELECT ON vendors, tenants, tenant_secrets TO facet_app;
GRANT SELECT, INSERT, UPDATE ON approvals, audit_heads TO facet_app;
GRANT SELECT, INSERT ON audit_entries TO facet_app;
GRANT EXECUTE ON FUNCTION current_tenant() TO facet_app;
