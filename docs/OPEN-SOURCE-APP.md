# Open-Source Reference App and Deployment Sketch

This document maps the disclosed mechanism onto a small, self-contained open-source application and sketches how it deploys on a real Kubernetes cluster (e.g. AKS). Nothing here requires proprietary code, credentials, or a specific cloud — the reference is provider-agnostic behind injectable adapters.

## The reference app

The `src/` reference is a library plus a runnable demo, not a service — deliberately, because the mechanism *is* a control-loop, not a server. It has four parts:

- **`core.js`** — the storage-agnostic reconcile engine: `deriveTtlMinutes()`, `ensureOn()`, `forceOff()`, `ensureOff()`, and `watchdogTick()`. It takes an injected `cluster` adapter and a `clock`, so it can run against a real cluster or the in-memory fake with zero code change.
- **`cluster-stub.js`** — an in-memory fake implementing the adapter interface: an edge-route record, a lock record, an app-env map, and a controllable clock. It stands in for kubectl/API access with no network and no credentials.
- **`example.js`** — a driver that runs three scenarios (happy path, dead-deployer, abandoned hang) and prints each reconcile outcome so the guarantees are observable offline.
- **`schema.sql`** — an optional SQL-backed intent-record variant for teams that prefer a database row over a ConfigMap.

To turn this into a production controller you implement the same adapter interface against your real edge and store. Two concrete surfaces:

**Adapter method → real binding**

| Adapter method | Production implementation |
|----------------|---------------------------|
| `getObservedRoute()` | Read the edge tunnel's route ConfigMap; classify the managed hostname's backend as `maintenance` / `gateway` / `unknown` |
| `setRoute(target)` | Rewrite that binding and restart the tunnel deployment |
| `getLock()` / `putLock()` / `deleteLock()` | Read/write the `deploy-lock` ConfigMap (or a DB row per `schema.sql`) |
| `setAppEnv(k,v)` | `kubectl set env` on the gateway deployment to clear the in-app flag |
| `now()` | Wall clock (UTC) |

## Wiring the three layers in a real cluster

**Layer 1 — in-band trap.** Wrap the disruptive deploy in a script that installs `trap 'ensure_off_force' EXIT INT TERM` and calls `ensureOn(ttl)` after verifying the maintenance backend is Ready. The trap calls the force variant because process exit declares the deploy over.

**Layer 2 — the verb.** Ship `core.js` (or its shell equivalent) as the single source of truth for the decision. The human `off`, the trap, and the watchdog all call into it.

**Layer 3 — watchdog CronJob.** A least-privilege `CronJob` running every `P` minutes under a dedicated ServiceAccount with a Role scoped to exactly: `get/list/create/update/patch/delete` on the two ConfigMaps and `get/patch` on the two Deployments. Use `concurrencyPolicy: Forbid` (non-overlap), `backoffLimit: 0`, `restartPolicy: Never`, and `ttlSecondsAfterFinished` to GC finished jobs. The container needs only a kubectl-capable image and a mounted script.

## AKS deployment sketch

```yaml
# ServiceAccount + Role + RoleBinding (least privilege) — namespace: your-app-ns
# CronJob: schedule "*/P * * * *", concurrencyPolicy: Forbid
# container: kubectl-capable image, runs the ensure-off reconcile
# Role rules:
#   configmaps: [get,list,create,update,patch,delete]
#   deployments (apps): [get,patch]
```

Key operational cautions distilled from running this in production:

1. **Do not source the watchdog image from a registry that can be purged.** If the watchdog image disappears, the watchdog enters `ImagePullBackOff` and the dead-man's switch is silently disarmed — the exact failure it exists to prevent. Pin a stable, always-available image.
2. **Keep build and image-prepull *outside* the maintenance window** so the TTL only has to cover the rollout wait (`R`), keeping it tight while safe.
3. **Enforce the coupling at build time.** Before engaging, compute `R + M`; if the configured TTL is smaller, warn loudly and recommend a corrected minimum.
4. **Verify the maintenance backend is Ready before repointing** — never fail *open* onto an unready maintenance service.

## Running the demo offline

```
node src/example.js
```

No network, no cloud, no credentials — it exercises `core.js` against `cluster-stub.js` and prints DEFER/RESTORE/NOOP outcomes for each scenario, demonstrating early-exposure impossibility and the `TTL + P` stranding bound. The demo is the enabling artifact: it shows the mechanism working end-to-end in a form anyone can reproduce.