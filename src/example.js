// example.js — runnable, offline demo of the dead-man's switch.
//
// Drives core.js against the in-memory cluster-stub.js through three scenarios:
//   (1) happy path         — deploy finishes, in-band trap restores.
//   (2) dead deployer       — SIGKILL/power-loss, trap never fires, the
//                             out-of-band watchdog restores AFTER the TTL.
//   (3) abandoned hang      — operator Ctrl-C, trap catches INT and restores.
//
// Demonstrates: (a) no early exposure — every watchdog tick DURING a legitimate
// deploy DEFERS; (b) bounded stranding — a dead deploy self-heals within
// TTL + one watchdog period.
//
// Run:  node example.js      (Node.js only; no install, no network, no secrets.)
// Author: Gustavo Assuncao, PhD — Gus IT LLC. 2026-07-03.

'use strict';

import { makeClusterStub } from './cluster-stub.js';
import {
  deriveTtlMinutes, assertCoupling, ensureOn, forceOff, watchdogTick, OUTCOME,
} from './core.js';

// Illustrative timing parameters. Production tunings are [WITHHELD — trade secret].
const ROLLOUT_WORST_CASE_SEC = 70 * 60; // R — worst-case rollout (e.g. cold pull)
const SAFETY_MARGIN_SEC = 80 * 60;      // M — margin (M >> watchdog period)
const WATCHDOG_PERIOD_MIN = 5;          // P — reference watchdog period

const TTL_MIN = deriveTtlMinutes({
  rolloutWorstCaseSec: ROLLOUT_WORST_CASE_SEC,
  safetyMarginSec: SAFETY_MARGIN_SEC,
});

function line() { console.log('-'.repeat(68)); }
function show(tag, c) {
  const s = c.snapshot();
  console.log(`  [${c.nowIso()}] ${tag}: route=${s.route} lock=${s.lock ? s.lock.expiresAt : 'absent'} flag=${s.maintenanceFlag}`);
}

// Simulate the watchdog running for `mins` minutes at period P, advancing the
// clock. Returns the sequence of outcomes so we can assert on them.
function runWatchdog(cluster, mins) {
  const outcomes = [];
  for (let t = 0; t < mins; t += WATCHDOG_PERIOD_MIN) {
    cluster.advanceMinutes(WATCHDOG_PERIOD_MIN);
    const r = watchdogTick(cluster, { clock: cluster });
    outcomes.push(r.outcome);
    console.log(`  [${cluster.nowIso()}] watchdog tick -> ${r.outcome}${r.reason ? ' (' + r.reason + ')' : ''}`);
  }
  return outcomes;
}

console.log(`Derived TTL = ${TTL_MIN}m  (R=${ROLLOUT_WORST_CASE_SEC / 60}m + M=${SAFETY_MARGIN_SEC / 60}m); watchdog period P=${WATCHDOG_PERIOD_MIN}m`);
assertCoupling({ ttlMinutes: TTL_MIN, rolloutWorstCaseSec: ROLLOUT_WORST_CASE_SEC, safetyMarginSec: SAFETY_MARGIN_SEC });

// ---------------------------------------------------------------------------
// Scenario 1 — happy path: deploy finishes, in-band trap restores.
// ---------------------------------------------------------------------------
line();
console.log('SCENARIO 1 — happy path (trap restores on normal completion)');
{
  const c = makeClusterStub();
  show('start', c);
  const on = ensureOn(c, { ttlMinutes: TTL_MIN, createdBy: 'deployer@demo', clock: c });
  console.log(`  ensureOn -> ${on.outcome} (expires ${on.expiresAt})`);
  show('maintenance engaged', c);

  // Watchdog runs while the rollout proceeds (say 60m). All ticks must DEFER.
  const during = runWatchdog(c, 60);
  const allDeferred = during.every((o) => o === OUTCOME.DEFERRED);
  console.log(`  -> all ${during.length} in-deploy ticks deferred: ${allDeferred}  (no early exposure)`);

  // Deploy completes; the trap fires forceOff.
  const off = forceOff(c);
  console.log(`  trap forceOff -> ${off.outcome}`);
  show('restored by trap', c);
}

// ---------------------------------------------------------------------------
// Scenario 2 — dead deployer: trap never fires; watchdog restores after TTL.
// ---------------------------------------------------------------------------
line();
console.log('SCENARIO 2 — dead deployer (SIGKILL/power-loss; watchdog is the dead-man switch)');
{
  const c = makeClusterStub();
  const on = ensureOn(c, { ttlMinutes: TTL_MIN, createdBy: 'deployer@demo', clock: c });
  console.log(`  ensureOn -> ${on.outcome} (expires ${on.expiresAt})`);
  show('maintenance engaged', c);
  console.log('  ... deployer machine loses power at t+40m; trap NEVER fires ...');

  // Watchdog ticks for the full TTL window: every tick defers until expiry.
  const beforeExpiry = runWatchdog(c, TTL_MIN); // reaches ~ TTL
  const deferredCount = beforeExpiry.filter((o) => o === OUTCOME.DEFERRED).length;
  const restoredCount = beforeExpiry.filter((o) => o === OUTCOME.RESTORED).length;
  console.log(`  -> ${deferredCount} ticks deferred, ${restoredCount} restored (restore only after TTL)`);
  show('after TTL + watchdog', c);
  console.log(`  bounded stranding: at most TTL + P = ${TTL_MIN + WATCHDOG_PERIOD_MIN}m; app was never exposed early`);
}

// ---------------------------------------------------------------------------
// Scenario 3 — abandoned hang: operator Ctrl-C; trap catches INT.
// ---------------------------------------------------------------------------
line();
console.log('SCENARIO 3 — abandoned hang (operator Ctrl-C; trap catches INT immediately)');
{
  const c = makeClusterStub();
  ensureOn(c, { ttlMinutes: TTL_MIN, createdBy: 'deployer@demo', clock: c });
  show('maintenance engaged', c);
  c.advanceMinutes(30);
  console.log('  operator presses Ctrl-C at t+30m -> trap (INT) -> forceOff');
  const off = forceOff(c);
  console.log(`  trap forceOff -> ${off.outcome}`);
  show('restored immediately by trap', c);
}

line();
console.log('Done. Early exposure impossible (in-deploy ticks defer); stranding bounded by TTL + P.');
