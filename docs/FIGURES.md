# Figures

Four diagrams for *Dual-Layer Dead-Man's Switch for Edge Maintenance Routing*. Each renders with any Mermaid-compatible viewer.

## Figure 1 — The two committed facts and the reconciled truth

Engaging maintenance commits two facts atomically: the externally-observable edge route (Fact A) and the TTL-stamped intent record (Fact B). Maintenance is legitimate **only** when both agree; every other combination is a divergence the reconciler corrects toward the site being up.

```mermaid
flowchart TD
  A["Fact A: edge route\ngateway-svc -> maintenance-svc"] --> R{Reconciled truth}
  B["Fact B: deploy-lock\nexpires-at = now + TTL"] --> R
  R -->|route=maint AND lock unexpired| KEEP["KEEP maintenance\n(deploy in progress)"]
  R -->|route=maint AND lock absent/expired| FIX["RESTORE route + flag,\ndelete lock"]
  R -->|route=gateway| CLEAN["Normal: delete stray lock, noop"]
```

**Caption.** The intent record is not a cleanup timer; it is the machine-readable answer to "is a deploy supposed to be happening now?" The reconciler keys on divergence between it and the observed route.

## Figure 2 — Three layers, one verb

The in-band trap (fast path) and the out-of-band watchdog (dead-man's switch) both delegate to a single idempotent `ensure-off` verb, so all recovery paths make byte-identical decisions.

```mermaid
flowchart LR
  T["Layer 1: trap EXIT/INT/TERM\n(graceful, signalled)"] --> E["Layer 2: ensure-off()\nobserved-state-first,\ndefer-vs-force"]
  W["Layer 3: watchdog every P min\n(SIGKILL, power loss, abandon)"] --> E
  E --> S["route restored, lock cleared"]
```

**Caption.** Centralizing the decision in one verb makes it impossible for the human, trap, and watchdog paths to encode subtly different — and therefore conflicting — rules.

## Figure 3 — The non-interference coupling

With `TTL ≥ R + M`, every watchdog tick that fires during the rollout observes an unexpired lock and defers, so an in-progress deploy is provably never exposed early.

```mermaid
sequenceDiagram
  autonumber
  participant Dep as Deploy (trap)
  participant Edge as Edge route
  participant Lock as deploy-lock (TTL >= R+M)
  participant Wd as Watchdog (every P)
  Dep->>Edge: repoint -> maintenance
  Dep->>Lock: expires-at = now + TTL
  loop each tick during rollout (<= R)
    Wd->>Lock: unexpired? YES -> DEFER
  end
  alt normal completion
    Dep->>Edge: trap force-restore -> gateway
    Dep->>Lock: delete lock
  else SIGKILL / power loss
    Note over Lock: expires at now + TTL
    Wd->>Edge: lock expired -> force restore
  end
```

**Caption.** The single arithmetic relationship `TTL ≥ R + M` converts a watchdog that *might* race the deploy into one that is *provably* non-interfering.

## Figure 4 — Fail-closed ordering and crash windows

The lock is written *after* the route flip, so a crash between the two leaves route=maintenance with no lock — which the next tick reads as "restore," the fail-closed (site-up) direction.

```mermaid
stateDiagram-v2
  [*] --> RoutedGateway
  RoutedGateway --> RoutedMaint: repoint (Fact A)
  RoutedMaint --> Locked: write lock (Fact B)
  RoutedMaint --> RoutedGateway: crash here -> next tick sees no lock -> RESTORE
  Locked --> RoutedGateway: trap off / lock expiry + watchdog
  RoutedGateway --> [*]
```

**Caption.** Neither partial state can strand the site beyond `TTL + P`: a pre-lock crash restores at the next tick; a post-lock crash restores at lock expiry plus one tick.

## Notes on rendering

All figures are plain Mermaid and embed cleanly in Markdown, GitHub, or the defensive-publication archive. They are illustrative of the disclosed mechanism and carry no proprietary topology or credentials — service names are generic (`gateway-svc`, `maintenance-svc`) and all timing symbols (`R`, `M`, `TTL`, `P`) are parameters, with production tunings withheld as trade secret.