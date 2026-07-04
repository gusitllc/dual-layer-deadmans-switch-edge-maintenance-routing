-- schema.sql — optional SQL-backed variant of the TTL-stamped intent record.
--
-- For environments that prefer a database row over a cluster ConfigMap. The
-- reconcile logic in core.js is UNCHANGED: presence-and-freshness of the row is
-- the entire semantic (present + expires_at in the future => defer; absent or
-- expires_at in the past => restore).
--
-- Clean-room, no proprietary schema, no data. Author: Gustavo Assuncao, PhD,
-- Gus IT LLC (Florida, USA), 2026-07-03. AGPL-3.0-or-later + commercial.

-- One live row per managed public hostname. A single-row-per-host uniqueness
-- constraint makes engage atomic (upsert) and restore a simple delete.
CREATE TABLE IF NOT EXISTS deploy_lock (
  hostname     TEXT PRIMARY KEY,          -- the managed public hostname
  expires_at   TIMESTAMPTZ NOT NULL,      -- dead-man's-switch trip time (TTL)
  created_by   TEXT NOT NULL,             -- provenance: operator/agent id (audit only)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index to let the watchdog cheaply find expired locks.
CREATE INDEX IF NOT EXISTS deploy_lock_expires_idx ON deploy_lock (expires_at);

-- Engage (Fact B): write/refresh the intent record with TTL. Called AFTER the
-- edge route is repointed to maintenance, so a crash between the two leaves the
-- route on maintenance with no row -> next watchdog tick restores (fail-closed).
--   INSERT INTO deploy_lock (hostname, expires_at, created_by)
--   VALUES ($1, now() + ($2 || ' minutes')::interval, $3)
--   ON CONFLICT (hostname) DO UPDATE
--     SET expires_at = EXCLUDED.expires_at,
--         created_by = EXCLUDED.created_by,
--         created_at = now();

-- Read (reconcile decision): is there an UNEXPIRED lock for this host?
--   SELECT expires_at FROM deploy_lock
--   WHERE hostname = $1 AND expires_at > now();
--   -- a row => DEFER; no row => restore (absent or expired).

-- Restore: delete the intent record (idempotent).
--   DELETE FROM deploy_lock WHERE hostname = $1;

-- Optional GC: sweep long-expired rows (belt-and-suspenders; the watchdog
-- already deletes on restore).
--   DELETE FROM deploy_lock WHERE expires_at < now() - interval '1 day';
