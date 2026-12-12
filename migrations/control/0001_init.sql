-- Control D1 (global). Holds NO conversation content: no message bodies, no customer phone numbers.
-- Times are ms since epoch (INTEGER).

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'trial',
  status TEXT NOT NULL DEFAULT 'active',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  country TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'agent', 'viewer')),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id);

-- id_hash = sha256 hex of the random session id in the cookie. The raw id is never stored.
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  csrf TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS login_tokens_expires ON login_tokens(expires_at);

-- One phone number belongs to exactly one tenant (PRIMARY KEY). token_cipher is AES-GCM under a per-tenant key.
-- display_phone is the business's own public number, not a customer's.
CREATE TABLE IF NOT EXISTS channels (
  phone_number_id TEXT PRIMARY KEY,
  waba_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  display_phone TEXT,
  token_cipher TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (waba_id, phone_number_id)
);
CREATE INDEX IF NOT EXISTS channels_tenant ON channels(tenant_id);

CREATE TABLE IF NOT EXISTS widget_keys (
  key TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  allowed_origins TEXT NOT NULL DEFAULT '[]' -- JSON array of origins, e.g. ["https://example.com"]
);
CREATE INDEX IF NOT EXISTS widget_keys_tenant ON widget_keys(tenant_id);

CREATE TABLE IF NOT EXISTS usage_totals (
  tenant_id TEXT NOT NULL,
  month TEXT NOT NULL, -- yyyy-mm
  key TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, month, key)
);

CREATE TABLE IF NOT EXISTS tenant_schema (
  tenant_id TEXT PRIMARY KEY,
  version TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS support_access (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  operator TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_by TEXT
);
CREATE INDEX IF NOT EXISTS support_access_tenant ON support_access(tenant_id);

-- Content-free audit trail: who did what to which tenant. Never message text.
CREATE TABLE IF NOT EXISTS platform_audit (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  tenant_id TEXT
);
CREATE INDEX IF NOT EXISTS platform_audit_tenant ON platform_audit(tenant_id, at);

-- TODO(later migration): plans, subscriptions, meta_rate_card (architecture 4.3).
