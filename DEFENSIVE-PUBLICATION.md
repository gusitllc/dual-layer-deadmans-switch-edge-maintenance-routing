# Dual-Layer Dead-Man's Switch for Edge Maintenance Routing

### A TTL-stamped deploy-lock intent record reconciled against observed edge-route state, with a shared idempotent restore verb driven from three independent layers, provably non-interfering with in-progress deploys

| Field | Value |
|-------|-------|
| Document type | Technical Defensive Publication (public prior art) |
| Title | Dual-Layer Dead-Man's Switch for Edge Maintenance Routing (TTL Deploy-Lock ConfigMap + Route-State Watchdog) |
| Author | Gustavo Assuncao, PhD |
| Publisher | Gus IT LLC (Florida, USA) |
| Publication date | 2026-07-03 |
| Version | 1.0 |
| Classification | Public |
| License | AGPL-3.0-or-later + commercial (dual-licensed; commercial terms via Gus IT LLC) |
| Deposit channel | Public Git repository + defensive-publication archive (timestamped) |
| Field | Deploy / CD — edge failsafe and self-healing maintenance routing |

## Abstract

This publication discloses a fail-closed control mechanism that guarantees a maintenance page cannot outlive the deployment that raised it. When a deploy needs to take a public site offline, two facts are committed atomically: (1) the edge tunnel's route configuration is rewritten to point the public hostname at a static maintenance backend instead of the application gateway, and (2) a TTL-stamped **deploy-lock intent record** is written declaring how long maintenance is legitimately expected to last. Recovery is provided by three independent layers that all converge on one idempotent verb, `ensure-off`: an in-band process trap on `EXIT`/`INT`/`TERM` that always attempts restoration; the `ensure-off` verb itself, which reconciles the **actual observed** edge-route state against the intent record rather than trusting any in-memory belief; and an out-of-band watchdog that runs the same verb on a fixed period. The reconciler is keyed on divergence between observed route and TTL-stamped intent: it **defers** restoration while an unexpired lock is present (a deploy is genuinely in progress) and force-restores the route, the in-application maintenance flag, and deletes the lock only when the lock is absent or expired. Because the TTL is derived to outlast the worst-case rollout, an in-progress deploy is provably never exposed early; because the watchdog runs on a bounded period, a forgotten or crashed maintenance state self-heals within TTL plus one watchdog period. We disclose the mechanism, a data model, a worked example, four diagrams, a prior-art delta, and enabling clean-room reference code, to establish dated public prior art.

---

## 1. Executive Summary

### 1.1 Thesis

Taking a production website into a maintenance state during a deploy is trivial. **Getting it reliably back out** is the unsolved-in-practice problem, because the process that raised maintenance is exactly the process most likely to die, hang, be `kill -9`'d, lose its network, or be abandoned by a distracted operator — and when it dies, the "turn it back on" step dies with it. The result is a self-inflicted outage: the site sits on a maintenance page indefinitely, and no code is broken.

This publication discloses a mechanism that removes the single point of failure by decoupling the *intent* to be in maintenance from the *process* that engaged it, and by making recovery a property of the **cluster's observed state** rather than of any surviving process. The core idea is a **dead-man's switch with two nested guards**: an in-band trap that fires when the deploy process ends by any means it can catch, and a periodic out-of-band watchdog that fires regardless of whether the deploy process still exists. Both guards call the identical idempotent reconcile verb, and that verb makes its decision by reading the live edge route and comparing it against a TTL-stamped intent record.

The non-obvious contribution is the **coupling constraint**: the TTL on the intent record is not a cosmetic "clean up eventually" timer — it is *derived* to strictly outlast the maximum rollout duration. This single arithmetic relationship is what makes the watchdog safe to run continuously without ever risking exposure of a half-rolled deploy. It converts "a watchdog that might race the deploy" into "a watchdog that is provably non-interfering."

### 1.2 Contributions

1. **A TTL-stamped deploy-lock as an intent record** distinct from, and reconciled against, the observed edge-route configuration — divergence between the two is the sole trigger for action.
2. **A single idempotent `ensure-off` verb** shared verbatim by three callers (human operator, in-band process trap, out-of-band watchdog), so all recovery paths make byte-identical decisions and cannot disagree.
3. **A defer-vs-force decision rule** driven by lock presence and expiry: unexpired lock ⇒ defer (deploy in progress); absent/expired lock ⇒ force-restore route + in-app flag + delete lock.
4. **A TTL-outlasts-rollout coupling** that makes the watchdog provably non-interfering with in-progress deploys, with a build-time guard that warns when the coupling is violated.
5. **An observed-state-first reconciliation** that never trusts a cached belief about whether maintenance is on — it reads the actual edge route every tick, so it is correct even after the controlling process is gone.
6. **A bounded worst-case exposure** of `TTL + watchdog_period` for a forgotten/aborted maintenance state, and **zero early exposure** for an in-progress deploy.

### 1.3 What this is not

This is not a health-checked traffic router, not a canary/progressive-delivery controller, and not a distributed lock for mutual exclusion between deployers. It is a **liveness failsafe for the maintenance-page state itself** — a guarantee about how a specific piece of edge configuration returns to normal, independent of the fate of whatever set it.

---

## 2. Problem and the inadequacy of prior art

### 2.1 The failure this prevents

Consider a standard "hard" deploy that cannot be done with zero downtime — a `Recreate`-strategy rollout, a schema migration that must run with the app quiesced, or a stateful workload behind a read-write-once volume that can only bind one node at a time. The operator (human or agent) does this:

1. Repoint the public edge from the app to a static maintenance page.
2. Do the disruptive thing (migrate, set image, wait for rollout).
3. Repoint the public edge back to the app.

Step 3 is a **liveness obligation held by a single process**. Every one of the following breaks it:

- The deploy script is `Ctrl-C`'d, `SIGKILL`'d, or its terminal/SSH session drops.
- The rollout wait hangs (a cold image pull on a fresh node can take tens of minutes) and the operator gives up and closes the laptop.
- The machine running the deploy loses power or network.
- An exception is thrown between step 2 and step 3 and the "restore" line never executes.
- An agent in an autonomous CD pipeline is preempted or its task is cancelled mid-deploy.

In all of these, **nothing is wrong with the application** — it is healthy and ready — but the public site shows a maintenance page until a human notices and manually intervenes. This is a common, embarrassing, and entirely avoidable class of outage.

### 2.2 Why the obvious fixes are inadequate

- **`trap 'restore' EXIT` alone** handles the graceful and even most-signalled cases, but a trap cannot fire on `SIGKILL`, on power loss, or on a hung wait the operator abandons without signalling the process. A trap is necessary but not sufficient.
- **A fixed timer / `at` job that flips maintenance off after N minutes** is unsafe: it has no knowledge of whether the deploy actually finished. If the rollout runs long, the timer exposes a half-rolled deploy; if it runs short, the timer either fires too late (still an outage) or races the deploy.
- **A Kubernetes `activeDeadlineSeconds` or Job TTL** cleans up the *deploy Job*, not the *edge route*, and does not know how to safely put the route back.
- **A liveness/readiness probe on the app** does not help: the app is healthy; the problem is entirely in the edge routing layer and its intent record.
- **Session/lease TTLs (etcd leases, Consul sessions, Redis key TTL, ZooKeeper ephemeral nodes)** auto-expire a key when a holder dies. This is the closest adjacent art and inspires the intent record, but a bare lease only tells you *the holder is gone* — it does not, by itself, (a) reconcile against the **actual** externally-observable edge route, (b) encode a **defer-while-valid** semantic that protects an in-progress deploy, or (c) guarantee non-interference via a **TTL-derived-from-rollout** coupling. A lease that simply expires and triggers a rollback would happily expose a deploy that is still rolling.

The gap the disclosed mechanism fills: a recovery decision that is **driven by observed external state**, **safe during a legitimately-long operation**, and **guaranteed to eventually act** even when every process involved is dead.

---

## 3. The mechanism in detail

### 3.1 Two committed facts and one reconciled truth

Engaging maintenance commits two facts:

- **Fact A — the edge route.** The public tunnel's route configuration (a ConfigMap consumed by the edge tunnel daemon) is rewritten so the public hostname resolves to the maintenance backend service instead of the gateway service, and the tunnel daemon is restarted so the change takes effect. This is the *externally observable* state — what a visitor actually experiences.
- **Fact B — the intent record (deploy-lock).** A small record is written atomically declaring *how long maintenance is legitimately expected to last*: a TTL-stamped `expires-at` timestamp, plus provenance (who/what created it). This is the *declared intent* — the machine-readable answer to "is a deploy supposed to be happening right now?"

The **reconciled truth** is a function of both: maintenance should remain up **iff** the route is on maintenance **and** the lock is present and unexpired. Any other combination is a divergence the reconciler corrects.

```mermaid
flowchart TD
  subgraph Commit["Engage maintenance (atomic pair)"]
    A["Fact A: rewrite edge route\ngateway-svc -> maintenance-svc\n+ restart tunnel daemon"]
    B["Fact B: write deploy-lock\nexpires-at = now + TTL\ncreated-by = deployer id"]
  end
  A --> R{Reconciled truth}
  B --> R
  R -->|route=maint AND lock present+unexpired| KEEP["KEEP maintenance up\n(deploy legitimately in progress)"]
  R -->|route=maint AND lock absent/expired| FIX["RESTORE: route->gateway,\nMAINTENANCE_MODE=false, delete lock"]
  R -->|route=gateway| CLEAN["Already normal:\ndelete any stray lock, noop"]
```

### 3.2 The shared idempotent `ensure-off` verb

The heart of the design is that **one verb** performs the reconciliation, and **three callers** invoke it. The verb takes no belief about the current state as input — it *observes* it:

```
ensure-off():
  observed = read_live_edge_route()          # gateway | maintenance | unknown
  if observed != maintenance:
      delete_lock_if_present()               # tidy stray intent record
      return NOOP
  lock = read_deploy_lock()                  # {expires_at} | absent
  if lock is present and lock.expires_at > now():
      return DEFERRED                        # a deploy is genuinely in progress
  # lock absent or expired -> the dead-man's switch has tripped
  set_edge_route(gateway) ; restart_tunnel()
  set_app_env(MAINTENANCE_MODE = false)      # also clear any in-app flag
  delete_lock()
  return RESTORED
```

Properties that make this safe to call from anywhere, at any frequency:

- **Idempotent.** Running it when already normal is a NOOP. Running it twice back-to-back yields the same terminal state.
- **Observed-state-first.** It never assumes maintenance is on because "we turned it on" — it reads the live route. This is why it is correct even when invoked by a fresh process that has no memory of the deploy (the watchdog).
- **Defer-safe.** While the lock is valid it refuses to act, so a caller cannot accidentally end maintenance during a legitimate long operation.
- **Force-complete.** Once the lock is gone or expired it fully restores *all* of the state it is responsible for: the edge route, the tunnel daemon, the in-app flag, and the lock record itself — no partial restoration that a later tick has to finish.

A separate **`off` (force)** entry point exists for the trusted in-band trap and for a human who explicitly wants to end maintenance now: it skips the defer check and always restores. The trap uses `off` because the process that owns the deploy has, by exiting, declared the deploy over; the watchdog uses `ensure-off` because it must protect a deploy that may still be running under a *different* process.

### 3.3 The three layers

```mermaid
flowchart LR
  subgraph L1["Layer 1 — in-band trap"]
    T["deploy process:\ntrap 'maintenance off' EXIT INT TERM"]
  end
  subgraph L2["Layer 2 — reconcile verb"]
    E["ensure-off()\nobserved-state-first,\ndefer-vs-force"]
  end
  subgraph L3["Layer 3 — out-of-band watchdog"]
    W["CronJob every P minutes\n-> ensure-off()"]
  end
  T -->|graceful/signalled exit| E
  W -->|SIGKILL/hang/power-loss/abandon| E
  E --> S["Edge route restored,\nlock cleared"]
```

**Layer 1 — in-band trap (fast path).** The deploy process installs `trap cleanup EXIT INT TERM`. On any catchable termination — normal completion, thrown error, `Ctrl-C`, `SIGTERM` from an orchestrator — the trap runs the force-restore. This handles the overwhelming majority of cases in seconds, with no waiting for a watchdog tick. It is best-effort: if the force-restore itself fails (e.g. transient API error), the trap logs that the watchdog will retry, and does not mask the failure.

**Layer 2 — the reconcile verb (the brain).** Both other layers delegate their decision to `ensure-off`. Centralizing the decision means the human path, the trap path, and the watchdog path can never encode subtly different rules — there is exactly one place that decides defer-vs-restore, and it decides from observed state.

**Layer 3 — out-of-band watchdog (the dead-man's switch).** A CronJob runs every fixed period `P` (reference period disclosed as 5 minutes; the precise production period is an operational choice) under a least-privilege ServiceAccount. It does not know or care whether any deploy process is alive. Every tick it runs `ensure-off`. This is the layer that catches the cases a trap cannot: `SIGKILL`, power loss, network partition of the deployer, a hung wait the operator abandoned, or an autonomous agent that was preempted. Because it runs unconditionally and reconciles from observed state, **the maintenance page cannot outlive the intent record by more than one period.**

### 3.4 The TTL-outlasts-rollout coupling (why the watchdog is non-interfering)

The watchdog's safety rests entirely on one relationship. Let:

- `R` = worst-case rollout duration the deploy must wait for (including cold image pulls),
- `M` = safety margin,
- `TTL` = the deploy-lock lifetime,
- `P` = watchdog period.

The engage step derives the TTL so that:

```
TTL  >=  R + M          (with M >> P)
```

Given this, consider any watchdog tick that fires *during* a legitimate deploy. The lock was stamped `expires-at = t_engage + TTL`, and the rollout completes no later than `t_engage + R`. Since `TTL >= R + M`, at every moment `t` in `[t_engage, t_engage + R]` we have `t < expires-at`, i.e. the lock is **unexpired for the entire deploy**. Therefore every watchdog tick during the deploy observes an unexpired lock and returns `DEFERRED`. **The watchdog provably never restores the route while a deploy is legitimately in progress** — it cannot expose a half-rolled pod. This is the non-interference property.

Conversely, once the deploy ends (whether it restored maintenance itself via the trap, or died), the lock either is deleted by the trap, or expires at `t_engage + TTL`. After expiry, the next watchdog tick — at most `P` later — restores the route. So the worst-case time the site spends stuck on maintenance after a *dead* deploy is bounded by `TTL + P` from engage, or equivalently `P` from lock-expiry.

A **build-time guard** enforces the coupling defensively: before engaging maintenance, the deploy computes `R + M` and, if the configured `TTL` is smaller, emits a loud warning (and recommends a corrected minimum). The build window (image build, prepull) is deliberately kept **outside** the maintenance window, so `R` covers only the rollout wait, keeping the TTL tight while still safe.

```mermaid
sequenceDiagram
  autonumber
  participant Dep as Deploy process (trap EXIT/INT/TERM)
  participant Edge as Edge route CM + tunnel
  participant Lock as deploy-lock (TTL)
  participant Wd as Watchdog CronJob (every P)
  Dep->>Edge: repoint gateway -> maintenance, restart tunnel
  Dep->>Lock: write expires-at = now + TTL  (TTL >= R + M)
  Note over Dep: perform rollout (<= R)
  Wd->>Edge: observe route = maintenance
  Wd->>Lock: lock unexpired? YES -> DEFER (non-interference)
  alt deploy completes normally
    Dep->>Edge: trap -> force restore -> gateway
    Dep->>Lock: delete lock
  else deploy is SIGKILLed / power loss
    Note over Dep: trap never fires
    Note over Lock: lock expires at now + TTL
    Wd->>Lock: lock absent/expired -> force restore
    Wd->>Edge: repoint maintenance -> gateway, restart tunnel
  end
```

### 3.5 Atomicity and ordering

Engage order is: (1) verify the maintenance backend is actually up (fail closed — never repoint to a maintenance service that is not ready), (2) repoint the route, (3) write the lock. Restore order is the mirror: repoint the route back, clear the in-app flag, delete the lock. The lock is written *after* the route flip so that a crash *between* the two leaves the route on maintenance with **no** lock — which the very next watchdog tick reads as "absent lock ⇒ force restore," i.e. the fail-closed direction (toward the site being *up*). A crash after both leaves a valid lock that protects the (possibly still-running under another process) deploy until expiry. Neither partial state can strand the site beyond `TTL + P`.

### 3.6 Observed-route detection

"Observed route" is read directly from the edge tunnel's live route configuration by matching the backend service the public hostname is bound to. Three outcomes are distinguished: `maintenance` (bound to the maintenance service), `gateway` (bound to the app service), and `unknown` (neither — treated conservatively as "not maintenance," so the reconciler does not act on a route it does not understand). This makes the detector robust to unrelated edits of the route config: it keys only on the specific backend binding it manages.

---

## 4. Data model

Two records participate. Both are deliberately tiny and stored in the cluster's own configuration store so they survive the death of any process.

**Edge-route record (Fact A).** The tunnel route configuration, a document mapping public hostnames to backend service URLs. The mechanism reads/writes only the single binding for the managed public hostname, flipping its backend between the gateway service URL and the maintenance service URL. Everything else in the document is preserved.

**Deploy-lock intent record (Fact B).** A minimal key/value record:

| Key | Type | Meaning |
|-----|------|---------|
| `expires-at` | ISO-8601 UTC timestamp | The instant after which maintenance is no longer legitimate; the dead-man's switch trip time. |
| `created-by` | string | Provenance: operator id + host, or agent id. Audit only; not used in the decision. |

Presence-and-freshness is the entire semantic: **present + `expires-at` in the future ⇒ defer; absent or `expires-at` in the past ⇒ restore.** The record carries no lease-renewal machinery — it is written once at engage with a TTL derived to cover the whole operation, which is simpler and more robust than heartbeating (a heartbeat process can die too). An equivalent SQL-backed variant is given in the reference `schema.sql` for environments that prefer a database intent record over a ConfigMap; the decision logic is identical.

The mechanism is storage-agnostic: the intent record can live in a ConfigMap annotation, a database row, an object-store object with a metadata timestamp, or any store both the deployer and the watchdog can read. The only requirements are durability across process death and a readable expiry timestamp.

---

## 5. Worked example

Scenario: a `Recreate`-strategy gateway deploy on a fresh node, so the new image cold-pulls (slow). `R = 70` minutes worst case, `M = 80` minutes, so the engage step derives `TTL = 150` minutes. Watchdog period `P = 5` minutes.

1. **t=0** — Deployer verifies the maintenance backend is Ready. It repoints the tunnel route to the maintenance service and restarts the tunnel. It writes `deploy-lock{expires-at = t0 + 150m}`. It installs `trap force-restore EXIT INT TERM`.
2. **t=0..70m** — Rollout proceeds (image pull + readiness). Watchdog ticks at t=5,10,…,70. Every tick observes route=maintenance, reads the lock, finds `expires-at = t0+150m > now`, returns **DEFERRED**. The site stays on the maintenance page — correctly, because the deploy is genuinely mid-flight.
3a. **Happy path — t=62m** — Rollout completes; the deploy process exits normally. The trap fires `off (force)`: repoints route to gateway, restarts tunnel, sets `MAINTENANCE_MODE=false`, deletes the lock. The next watchdog tick observes route=gateway and does nothing. **Total maintenance ≈ 62 minutes, ending the instant the deploy finished.**
3b. **Dead-deployer path — t=40m** — The deployer's machine loses power mid-pull. The trap never fires. The lock remains, valid until t0+150m. Watchdog ticks at t=45,…,150 all observe an unexpired lock and **DEFER** (they cannot tell this deploy is dead vs. slow — and deferring is the safe choice, since the app is still quiesced/unavailable anyway). At **t=150m** the lock expires. The tick at **t=150m** (or the next one, ≤ t=155m) observes route=maintenance + lock expired ⇒ **force restore**. Site returns to the gateway. Worst-case stuck time `= TTL + P = 155m`, with **zero risk of exposing a half-rolled deploy** at any earlier tick.
3c. **Abandoned path — operator `Ctrl-C`s the hung wait at t=30m** — The trap catches `INT` and force-restores immediately. If instead the operator `kill -9`s the process, the trap cannot fire and case 3b's watchdog bound applies.

The example shows the two guarantees in action: **early exposure is impossible** (every in-deploy tick defers), and **stranding is bounded** (`TTL + P`).

---

## 6. Prior-art delta

| Prior approach | What it gives | What it lacks vs. this disclosure |
|----------------|---------------|-----------------------------------|
| `trap … EXIT` in a deploy script | Cleanup on catchable exit | No recovery on SIGKILL / power loss / abandoned hang; no out-of-band guard |
| Fixed timer / `at` job to un-maintenance | Eventual flip-off | No knowledge of deploy progress — exposes a running deploy or acts too late; not observed-state-driven |
| Distributed lease / session TTL (etcd, Consul, Redis, ZooKeeper ephemeral) | Auto-expire on holder death | Bare expiry ≠ reconcile against *observed edge route*; no defer-while-valid protecting an in-progress deploy; no TTL-outlasts-rollout non-interference proof |
| Kubernetes Job `activeDeadlineSeconds` / TTL-after-finished | Cleans up the Job object | Does not restore the *edge route*; no safe put-back logic |
| Liveness/readiness probes | App-health-driven traffic gating | Orthogonal — the app is healthy; the fault is in edge routing/intent |
| Progressive delivery / canary controllers (Argo Rollouts, Flagger) | Health-gated traffic shifting | Manage rollout traffic, not a maintenance-page dead-man's switch; do not bound "stuck on maintenance" time |
| Reconciler/operator pattern (generic) | Drive observed toward desired state | This disclosure's specific novelty: desired state is a *TTL-stamped intent record* and the reconciler is *provably non-interfering with an in-progress mutation via TTL-outlasts-rollout* |

**The honest novelty nub.** Reconcilers, TTL leases, and deploy traps all exist. The non-obvious, defensible combination disclosed here is: a reconciler whose desired-state input is a **TTL-stamped intent record**, whose action is keyed on **divergence between that record and the actual observed external edge-route**, which **defers while the record is valid** so it protects the very operation that created it, and which is made **provably non-interfering** by **deriving the TTL to outlast the rollout** — with the identical idempotent verb shared across an in-band trap and an out-of-band watchdog. It is the *coupling* and the *shared observed-state verb*, not any one ingredient, that is the contribution.

---

## 7. Claims

**Independent claim 1.** A method for restoring an edge-routing maintenance state, comprising: engaging maintenance by (a) rewriting an edge route record so a public hostname is bound to a maintenance backend instead of an application backend and (b) atomically writing an intent record bearing an expiry timestamp derived to be no earlier than a worst-case duration of a concurrent deployment operation; and recovering by executing an idempotent reconcile procedure from each of at least two independent invokers — an in-band process-termination handler of the deployment process and an out-of-band periodic job — wherein the reconcile procedure reads the actual current binding of the edge route record, and, when that binding is the maintenance backend, defers restoration while the intent record is present and unexpired and otherwise rebinds the edge route record to the application backend and deletes the intent record.

**Numbered dependent/prose claims.**

2. The method of claim 1, wherein the expiry timestamp is derived such that the intent record remains unexpired for the entire worst-case rollout duration, whereby every periodic reconcile invocation occurring during the deployment observes an unexpired intent record and defers, so that an in-progress deployment is never exposed early.

3. The method of claim 1, wherein a maximum time the maintenance state persists after termination of the deployment process is bounded by the intent-record TTL plus one period of the out-of-band periodic job.

4. The method of claim 1, wherein the identical reconcile procedure is invoked verbatim by a human operator command, by the in-band process-termination handler, and by the out-of-band periodic job, so that all recovery paths apply an identical defer-versus-restore decision.

5. The method of claim 1, wherein the reconcile procedure additionally clears an in-application maintenance flag as part of restoration.

6. The method of claim 1, wherein the intent record is written after the edge route is rewritten, such that a failure between the two operations leaves the edge route on maintenance with no intent record, which the next periodic reconcile invocation treats as an expired/absent intent and restores.

7. The method of claim 1, wherein the in-band process-termination handler is triggered on process exit, interrupt, and terminate signals, and performs a forced restoration that omits the defer check.

8. The method of claim 1, wherein the out-of-band periodic job runs under a least-privilege identity permitted only to read and write the edge route record, the intent record, and to restart the edge tunnel and set the application flag.

9. The method of claim 1, wherein rewriting the edge route record is followed by restarting an edge tunnel daemon so the new binding takes effect, and the reconcile procedure likewise restarts the daemon after restoring the binding.

10. The method of claim 1, wherein engaging maintenance is preceded by verifying the maintenance backend is ready, and is aborted if it is not, so the public hostname is never bound to an unready maintenance backend.

11. The method of claim 1, wherein the reconcile procedure classifies the observed edge route as maintenance, application, or unknown, and treats unknown conservatively as not-maintenance so it does not act on an unrecognized route.

12. The method of claim 1, wherein the intent record additionally stores provenance identifying the creating operator or agent, used for audit and not for the defer-versus-restore decision.

13. The method of claim 1, wherein a build-time guard computes the sum of the worst-case rollout duration and a safety margin and emits a warning when the configured TTL is smaller, defending the non-interference coupling.

14. The method of claim 1, wherein the image build and image prepull steps are performed before maintenance is engaged, so that the worst-case rollout duration bounding the TTL excludes build and pull time.

15. The method of claim 1, wherein the intent record is stored in one of: a cluster configuration object, a database row, or an object-store object with a metadata timestamp, and the reconcile procedure is otherwise unchanged.

16. The method of claim 1, wherein the out-of-band periodic job enforces non-overlapping execution so at most one reconcile runs at a time.

17. A system comprising an edge tunnel with a route record, a durable intent-record store, an in-band deployment process-termination handler, and an out-of-band periodic reconciler, configured to perform the method of any of claims 1–16.

---

## Appendix A — Reference implementation

The accompanying repository provides clean-room, dependency-free, offline-runnable Node.js (ESM) reference code (`src/core.js`, `src/cluster-stub.js`, `src/example.js`, `src/schema.sql`). `core.js` implements the storage-agnostic reconcile verb (`ensureOn`, `ensureOff`, `forceOff`, `watchdogTick`, `deriveTtlMinutes`) against an injected cluster adapter; `cluster-stub.js` is an in-memory fake edge/lock/clock with no real providers or credentials; `example.js` runs the happy-path, dead-deployer, and abandoned-hang scenarios and prints the reconciled outcomes. All provider access is behind injectable stubs.

## Appendix B — Withheld constants

Empirically-tuned production values are withheld as trade secret and appear as `[WITHHELD — trade secret]` in derived form. These include: the exact safety-margin `M`, the exact watchdog period in production, and the exact worst-case rollout envelope used to derive the TTL. The *relationships* (`TTL ≥ R + M`, worst-case stranding `= TTL + P`) are disclosed in full; the numeric tunings are not required to practice the mechanism and are omitted deliberately.

## Appendix C — Licensing and provenance

This document and the accompanying reference code are dual-licensed **AGPL-3.0-or-later** and, at the licensee's option, under **commercial terms** from Gus IT LLC (Florida, USA). Publication of this disclosure is intended to establish dated public prior art barring third parties from obtaining patents over the disclosed mechanism. Contact: gus@gusit.de.

*Publication date 2026-07-03. Author: Gustavo Assuncao, PhD. Publisher: Gus IT LLC (Florida, USA). Version 1.0.*