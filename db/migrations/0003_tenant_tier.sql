-- M3b: the vendor's plan for each customer (a pricing lever, principle 9). Render and action
-- policies in element manifests match on it. Set by the vendor at provisioning, never by a session.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'standard'
  CHECK (tier ~ '^[a-z][a-z0-9-]{0,39}$');
