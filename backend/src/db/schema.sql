CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  name_kn TEXT,
  category TEXT DEFAULT 'RATION_SHOP',
  address TEXT NOT NULL,
  is_open INTEGER DEFAULT 1,
  accepting_tokens INTEGER DEFAULT 1,
  is_paused INTEGER DEFAULT 0,
  pause_reason TEXT,
  counter_count INTEGER DEFAULT 1,
  remote_arrival_deadline_mins INTEGER DEFAULT 20,
  physical_headcount_reported INTEGER DEFAULT 0,
  last_headcount_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT CHECK(role IN ('OPERATOR', 'ADMIN')) NOT NULL,
  assigned_shop_id TEXT REFERENCES shops(id) ON DELETE SET NULL,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS daily_sequences (
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  queue_date TEXT NOT NULL,
  last_sequence INTEGER DEFAULT 0,
  PRIMARY KEY (shop_id, queue_date)
);

CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  queue_date TEXT NOT NULL,
  token_number TEXT NOT NULL,
  sequence_num INTEGER NOT NULL,
  customer_ref TEXT NOT NULL,
  customer_name TEXT,
  source TEXT CHECK(source IN ('REMOTE', 'WALK_IN')) NOT NULL,
  is_physically_present INTEGER DEFAULT 0,
  status TEXT CHECK(status IN ('WAITING', 'SERVING', 'COMPLETED', 'CANCELLED', 'NO_SHOW')) NOT NULL,
  priority_score INTEGER NOT NULL,
  registered_at TEXT NOT NULL,
  arrived_at TEXT,
  arrival_deadline TEXT,
  service_started_at TEXT,
  completed_at TEXT,
  service_duration_secs INTEGER,
  UNIQUE(shop_id, queue_date, token_number)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  shop_id TEXT REFERENCES shops(id) ON DELETE CASCADE,
  actor_id TEXT,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
