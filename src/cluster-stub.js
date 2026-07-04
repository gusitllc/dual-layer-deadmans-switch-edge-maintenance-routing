// cluster-stub.js — in-memory fake of the edge + intent-record + clock.
//
// Implements the adapter contract core.js depends on, with ZERO network and
// ZERO credentials. Stands in for kubectl/API access so the mechanism can be
// exercised fully offline. Not production code.
//
// Clean-room. No proprietary topology. Service names are generic.
// Author: Gustavo Assuncao, PhD — Gus IT LLC. 2026-07-03. AGPL-3.0-or-later + commercial.

'use strict';

const GATEWAY_SVC = 'gateway-svc';
const MAINT_SVC = 'maintenance-svc';

export function makeClusterStub({ startMs = Date.parse('2026-07-03T12:00:00Z'), maintenanceBackendReady = true } = {}) {
  // The edge route record: which backend the managed public hostname binds to.
  let routeBackend = GATEWAY_SVC;
  let tunnelRestarts = 0;
  // The intent record (deploy-lock): null when absent.
  let lock = null; // { expiresAt, createdBy }
  // The app env (in-app maintenance flag).
  const appEnv = { MAINTENANCE_MODE: 'false' };
  // Controllable clock.
  let nowMs = startMs;
  const log = [];

  return {
    // ----- adapter contract -----
    isMaintenanceBackendReady() { return maintenanceBackendReady; },

    getObservedRoute() {
      if (routeBackend === MAINT_SVC) return 'maintenance';
      if (routeBackend === GATEWAY_SVC) return 'gateway';
      return 'unknown';
    },
    setRoute(target) {
      const next = target === 'maintenance' ? MAINT_SVC : GATEWAY_SVC;
      if (next !== routeBackend) {
        routeBackend = next;
        tunnelRestarts += 1; // rewriting the route restarts the tunnel daemon
        log.push(`setRoute -> ${target} (tunnel restart #${tunnelRestarts})`);
      }
    },
    getLock() { return lock ? { ...lock } : null; },
    putLock({ expiresAt, createdBy }) {
      lock = { expiresAt, createdBy };
      log.push(`putLock expires-at=${expiresAt} by=${createdBy}`);
    },
    deleteLock() {
      if (lock) { log.push('deleteLock'); lock = null; }
    },
    setAppEnv(key, value) {
      appEnv[key] = value;
      log.push(`setAppEnv ${key}=${value}`);
    },
    now() { return nowMs; },

    // ----- test/demo helpers (not part of the adapter contract) -----
    advanceMinutes(m) { nowMs += m * 60_000; return this; },
    nowIso() { return new Date(nowMs).toISOString(); },
    snapshot() {
      return {
        route: this.getObservedRoute(),
        lock: lock ? { ...lock } : null,
        maintenanceFlag: appEnv.MAINTENANCE_MODE,
        tunnelRestarts,
      };
    },
    log,
  };
}
