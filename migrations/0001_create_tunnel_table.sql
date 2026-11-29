-- Migration number: 0001 	 2026-07-12T22:40:11.772Z

CREATE TABLE IF NOT EXISTS tunnel_config (
  key TEXT PRIMARY KEY,
  value TEXT
);

INSERT OR IGNORE INTO tunnel_config (key, value) VALUES ('tunnel_url', NULL);
