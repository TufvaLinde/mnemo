-- Usage counters only. No text, no keys, no plain IP addresses.
CREATE TABLE installs (
  install_id TEXT PRIMARY KEY,
  micro_usd INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE TABLE ip_days (
  ip_hash TEXT NOT NULL,
  day TEXT NOT NULL,
  micro_usd INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, day)
);
CREATE TABLE months (
  month TEXT PRIMARY KEY,
  micro_usd INTEGER NOT NULL DEFAULT 0
);
