// core.js — Dual-Layer Dead-Man's Switch for Edge Maintenance Routing.
//
// Storage-agnostic reconcile engine. This is the SINGLE idempotent verb that
// every recovery path (human, in-band trap, out-of-band watchdog) delegates to.
// It takes an injected `cluster` adapter and a `clock` so it runs unchanged
// against a real cluster or the in-memory fake in cluster-stub.js.
//
// Clean-room, dependency-free, offline. No provider SDKs, no credentials.
//
// Author: Gustavo Assuncao, PhD — Gus IT LLC (Florida, USA). 2026-07-03.
// Dual-licensed AGPL-3.0-or-later + commercial.

'use strict';

// The adapter contract `cluster` must implement:
//   getObservedRoute() -> 'maintenance' | 'gateway' | 'unknown'
//   setRoute(target)                    // 'maintenance' | 'gateway'; restarts tunnel
//   getLock()          -> { expiresAt } | null    // expiresAt = ISO-8601 string
//   putLock({ expiresAt, createdBy })
//   deleteLock()
//   setAppEnv(key, value)               // clear in-app MAINTENANCE_MODE flag
// The `clock` must implement: now() -> epoch millis.

export const OUTCOME = Object.freeze({
  ENGAGED: 'engaged',
  RESTORED: 'restored',
  DEFERRED: 'deferred',
  NOOP: 'noop',
  ABORTED_BACKEND_NOT_READY: 'aborted-backend-not-ready',
});

// deriveTtlMinutes — the non-interference coupling: TTL must outlast the
// worst-case rollout so every watchdog tick during a legitimate deploy sees an
// unexpired lock and defers. Returns ceil((R + M) / 60) minutes.
//
// NOTE: rolloutWorstCaseSec and safetyMarginSec are illustrative here. The
// production tunings are [WITHHELD — trade secret]; only the RELATIONSHIP
// (TTL >= R + M) is load-bearing and is disclosed in full.
export function deriveTtlMinutes({ rolloutWorstCaseSec, safetyMarginSec }) {
  if (!(rolloutWorstCaseSec > 0)) throw new Error('rolloutWorstCaseSec must be > 0');
  if (!(safetyMarginSec >= 0)) throw new Error('safetyMarginSec must be >= 0');
  return Math.ceil((rolloutWorstCaseSec + safetyMarginSec) / 60);
}

// assertCoupling — build-time guard. Warns (does not throw) when the configured
// TTL cannot outlast the rollout, defending the non-interference property.
export function assertCoupling({ ttlMinutes, rolloutWorstCaseSec, safetyMarginSec }, warn = console.warn) {
  const needMin = Math.ceil((rolloutWorstCaseSec + safetyMarginSec) / 60);
  if (ttlMinutes < needMin) {
    warn(
      `WARNING: ttlMinutes=${ttlMinutes} may expire before the rollout completes; ` +
      `raise to at least ${needMin}m to preserve non-interference (TTL >= R + M).`
    );
    return false;
  }
  return true;
}

function lockIsUnexpired(lock, nowMs) {
  if (!lock || !lock.expiresAt) return false;
  const exp = Date.parse(lock.expiresAt);
  return Number.isFinite(exp) && exp > nowMs;
}

// ensureOn — engage maintenance. Commits two facts: (A) repoint edge route to
// the maintenance backend, then (B) write the TTL-stamped intent record.
// Fails CLOSED: aborts if the maintenance backend is not ready, so the public
// hostname is never bound to an unready page. The lock is written AFTER the
// route flip so a crash between them leaves route=maintenance with NO lock,
// which the next watchdog tick reads as 'restore' (the site-up direction).
export function ensureOn(cluster, { ttlMinutes, createdBy = 'unknown', clock = Date }) {
  if (typeof cluster.isMaintenanceBackendReady === 'function' && !cluster.isMaintenanceBackendReady()) {
    return { outcome: OUTCOME.ABORTED_BACKEND_NOT_READY };
  }
  cluster.setRoute('maintenance'); // Fact A (also restarts the tunnel)
  const nowMs = clock.now();
  const expiresAt = new Date(nowMs + ttlMinutes * 60_000).toISOString();
  cluster.putLock({ expiresAt, createdBy }); // Fact B
  return { outcome: OUTCOME.ENGAGED, expiresAt, ttlMinutes };
}

// restore — the private force-restore primitive shared by forceOff and the
// unguarded branch of ensureOff. Rebinds route to gateway, clears the in-app
// flag, deletes the lock. Idempotent and total.
function restore(cluster) {
  cluster.setRoute('gateway');
  try { cluster.setAppEnv('MAINTENANCE_MODE', 'false'); } catch { /* best-effort */ }
  cluster.deleteLock();
}

// forceOff — the trusted, unguarded restore. Used by the in-band trap and by a
// human who explicitly ends maintenance now. Skips the defer check because the
// process that owns the deploy has, by exiting, declared the deploy over.
export function forceOff(cluster) {
  restore(cluster);
  return { outcome: OUTCOME.RESTORED, forced: true };
}

// ensureOff — the GUARDED, idempotent reconcile verb. Observed-state-first:
// it reads the ACTUAL live route, never a cached belief. Defers while the lock
// is valid (protects an in-progress deploy under any process); otherwise it
// force-restores. This is the verb the watchdog runs every tick.
export function ensureOff(cluster, { clock = Date } = {}) {
  const observed = cluster.getObservedRoute();
  if (observed !== 'maintenance') {
    // 'gateway' or 'unknown' (unknown treated conservatively as not-maintenance).
    cluster.deleteLock(); // tidy any stray intent record
    return { outcome: OUTCOME.NOOP, observed };
  }
  const lock = cluster.getLock();
  if (lockIsUnexpired(lock, clock.now())) {
    return { outcome: OUTCOME.DEFERRED, reason: 'active-lock', expiresAt: lock.expiresAt };
  }
  restore(cluster);
  return { outcome: OUTCOME.RESTORED, reason: lock ? 'lock-expired' : 'lock-absent' };
}

// watchdogTick — the out-of-band dead-man's switch. It knows nothing about
// whether any deploy process is alive; it simply runs the shared verb. Every
// tick during a legitimate deploy defers (TTL >= R + M); once the lock is gone
// or expired, the next tick restores. Worst-case stranding = TTL + period.
export function watchdogTick(cluster, { clock = Date } = {}) {
  return ensureOff(cluster, { clock });
}
