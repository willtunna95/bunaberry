-- Orders recorded from Stripe webhooks. Basis for later order tracking and roast planning.
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,            -- Stripe Checkout Session id
  created TEXT NOT NULL,          -- ISO timestamp
  email TEXT, name TEXT, phone TEXT,
  address TEXT,                   -- JSON
  amount_total INTEGER NOT NULL,  -- pence
  amount_shipping INTEGER NOT NULL DEFAULT 0,
  livemode INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'paid',  -- paid, roasted, posted, refunded
  roasted_at TEXT, posted_at TEXT, tracking TEXT
);
CREATE TABLE IF NOT EXISTS order_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id),
  variant_id TEXT, grind TEXT, description TEXT,
  qty INTEGER NOT NULL, amount INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_lines_order ON order_lines(order_id);
-- Added for the admin (the Worker also adds these automatically if missing):
-- ALTER TABLE orders ADD COLUMN notes TEXT; payment_intent TEXT; carrier TEXT; rm_order_id TEXT; cancelled_at TEXT;
-- CREATE TABLE order_events (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL);
