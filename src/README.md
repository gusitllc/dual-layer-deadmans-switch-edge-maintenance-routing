# Reference Source — clean-room, illustrative

**Clean-room notice.** The code in this directory is an original, clean-room illustration written to *enable* the mechanism described in `../DEFENSIVE-PUBLICATION.md`. It contains **no proprietary code, no real provider SDKs, no cluster topology, no credentials, and no secrets**. All access to an "edge" or a "cluster" is behind an injectable adapter interface; the included adapter is a purely in-memory fake. The files are dependency-free Node.js (ESM) and run fully offline.

Its purpose is prior-art enablement: to show a person of ordinary skill that the disclosed mechanism works, in a form anyone can read and run. It is not production code and intentionally omits production concerns (auth to a real API, retries/backoff, structured logging, metrics).

## Run it

```bash
node example.js
```

Node.js only. No `npm install`. No network. No cloud. No credentials.

## Files

| File | Purpose |
|------|---------|
| `core.js` | The storage-agnostic reconcile engine. Exports `deriveTtlMinutes()`, `ensureOn()`, `forceOff()`, `ensureOff()`, and `watchdogTick()`. Takes an injected `cluster` adapter + `clock`. This is the single idempotent verb, shared by all callers. |
| `cluster-stub.js` | An in-memory fake implementing the adapter interface: an edge-route record, a lock record, an app-env map, and a controllable clock (`advanceMinutes`). Stands in for real cluster access with zero network and zero credentials. |
| `example.js` | A runnable driver that exercises three scenarios — happy path (trap restores), dead-deployer (SIGKILL/power-loss, watchdog restores after TTL), and abandoned hang (trap catches INT) — and prints each reconcile outcome. |
| `schema.sql` | An optional SQL-backed variant of the intent record (a `deploy_lock` table) for environments preferring a database row over a ConfigMap. The decision logic is unchanged. |

## Adapter contract

`core.js` depends only on this shape (implement it against your real edge/store to go to production):

```
getObservedRoute() -> 'maintenance' | 'gateway' | 'unknown'
setRoute(target)                     // 'maintenance' | 'gateway'; also restarts tunnel
getLock()          -> { expiresAt } | null
putLock({ expiresAt, createdBy })
deleteLock()
setAppEnv(key, value)                // clear in-app MAINTENANCE_MODE flag
now()              -> epoch millis
```

## Withheld constants

Empirically-tuned production values (safety margin, watchdog period, worst-case rollout envelope) appear as `[WITHHELD — trade secret]` in the docs. The demo uses illustrative, clearly-labeled example values; they are not the production tunings and are not required to understand or practice the mechanism.