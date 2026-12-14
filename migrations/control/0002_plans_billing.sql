-- Wave 2: signup, plans, subscriptions, billing events. Still NO conversation content in Control D1.
-- Times are ms since epoch (INTEGER).

ALTER TABLE tenants ADD COLUMN industry TEXT;
ALTER TABLE tenants ADD COLUMN deleted_at INTEGER;
-- tenants.status: 'active' | 'paused' (operator) | 'deleted'. Billing state lives in subscriptions.status.

-- seats / numbers NULL = unlimited.
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_usd INTEGER NOT NULL,
  replies_per_month INTEGER NOT NULL,
  seats INTEGER,
  numbers INTEGER
);

-- 'trial' is the plan every signup starts on. Trial size and the numbers column are assumptions (not in the brief).
INSERT OR IGNORE INTO plans (id, name, price_usd, replies_per_month, seats, numbers) VALUES
  ('trial',   'Trial',   0,   200,  2,    1),
  ('starter', 'Starter', 39,  1000, 2,    1),
  ('growth',  'Growth',  69,  3000, 5,    1),
  ('pro',     'Pro',     109, 8000, NULL, 2);

-- One row per tenant. provider_ref = the billing provider's subscription id (set by the first webhook).
-- checkout_ref = unguessable reference we generate and pass to the provider's checkout; it is how the first
-- webhook finds the tenant (never a tenant id taken from free metadata).
CREATE TABLE IF NOT EXISTS subscriptions (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  plan_id TEXT NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'paused', 'cancelled')),
  trial_ends_at INTEGER,
  current_period_end INTEGER,
  provider_ref TEXT,
  checkout_ref TEXT NOT NULL,
  past_due_since INTEGER,
  last_event_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_provider_ref ON subscriptions(provider_ref) WHERE provider_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_checkout_ref ON subscriptions(checkout_ref);
CREATE INDEX IF NOT EXISTS subscriptions_status ON subscriptions(status);

-- Provider event ids already applied (webhook replay protection).
CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- TODO(later migration): meta_rate_card (architecture 4.3).
