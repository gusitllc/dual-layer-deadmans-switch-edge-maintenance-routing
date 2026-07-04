# Prior Art

This disclosure sits at the intersection of three well-trodden areas — deploy-time cleanup handlers, TTL/lease-based liveness, and the reconciler/operator control loop. The mechanism is a specific, non-obvious *combination*, not any one ingredient. Below are representative real references and the precise delta.

## Representative references

- **POSIX `trap` / shell signal handling** (IEEE Std 1003.1). Establishes the in-band cleanup-on-exit idiom. Real, ubiquitous, and used here as Layer 1 — but a `trap` cannot fire on `SIGKILL`, power loss, or an abandoned hang.
- **Kubernetes CronJob** (kubernetes.io docs, `batch/v1`). The periodic out-of-band execution primitive used for Layer 3, with `concurrencyPolicy: Forbid` for non-overlap and `ttlSecondsAfterFinished` for job GC.
- **Kubernetes controller / reconciliation pattern** ("level-triggered reconciliation," kubernetes.io; Hausenblas & Schimanski, *Programming Kubernetes*, O'Reilly 2019). The observed-vs-desired control loop. This disclosure specializes the *desired* input to a TTL-stamped intent record and adds a provable non-interference property.
- **etcd leases** (etcd.io docs) and **Consul sessions** (developer.hashicorp.com). Keys/sessions that auto-expire when a holder stops renewing — the canonical "liveness via TTL" art and the closest adjacent prior art.
- **Redis key TTL / `EXPIRE`** (redis.io) and **ZooKeeper ephemeral znodes** (zookeeper.apache.org). Alternative dead-holder-detection substrates.
- **Argo Rollouts / Flagger** (argoproj.github.io; flagger.app). Progressive-delivery controllers that shift traffic based on health metrics — adjacent traffic-control art, but not a maintenance-page failsafe.
- **Cloudflare Tunnel `cloudflared` ingress rules** (developers.cloudflare.com). The class of edge component whose route record is rewritten; representative of any hostname→backend edge binding.
- **Kubernetes Job `activeDeadlineSeconds`** (kubernetes.io). Time-bounds a Job — cleans up the *process*, not the *edge route*.
- **Site Reliability Engineering** (Beyer et al., Google, O'Reilly 2016), ch. on release engineering and toil — motivates removing human-in-the-loop recovery obligations.

## Delta table

| Reference | Provides | Missing vs. this disclosure |
|-----------|----------|------------------------------|
| POSIX `trap EXIT` | In-band cleanup | No recovery on SIGKILL/power-loss/abandon; no out-of-band guard |
| etcd lease / Consul session | Auto-expire on holder death | Bare expiry, not reconcile against *observed edge route*; no defer-while-valid; no TTL-outlasts-rollout proof |
| Redis TTL / ZK ephemeral | Dead-holder detection | Same as leases — a substrate, not the decision logic or coupling |
| K8s reconciler pattern | Observed→desired loop | Generic; desired here is a TTL-stamped intent; adds provable non-interference |
| K8s CronJob | Periodic execution | A primitive; not the maintenance-recovery semantics |
| Argo Rollouts / Flagger | Health-gated traffic shift | Manages rollout traffic, not a maintenance dead-man's switch; no "stuck-on-maintenance" bound |
| Job `activeDeadlineSeconds` | Bounds the Job | Does not restore the edge route |
| Liveness/readiness probes | App-health gating | Orthogonal — app is healthy; fault is in edge intent |

## The honest novelty nub

Every ingredient exists. The defensible, non-obvious contribution is the **combination and its coupling**:

1. **Intent record as desired-state.** The reconciler's desired-state input is a *TTL-stamped intent record* (deploy-lock), and its trigger is *divergence between that record and the actual observed edge route* — not a bare key expiry, and not app health.
2. **Defer-while-valid.** The reconciler *protects the very operation that created the intent* by refusing to act while the record is unexpired — the opposite of a lease-triggered rollback, which would happily expose an in-progress deploy.
3. **Provable non-interference.** Deriving `TTL ≥ R + M` (TTL outlasts worst-case rollout) makes the continuously-running watchdog *provably* unable to expose a half-rolled deploy — with a build-time guard enforcing the coupling.
4. **One verb, three callers.** The identical idempotent, observed-state-first verb is shared verbatim by the human path, the in-band trap, and the out-of-band watchdog, so recovery paths cannot disagree.

No cited reference combines an intent-record-keyed reconciler, defer-while-valid semantics, and a TTL-outlasts-rollout non-interference guarantee for maintenance-route recovery. That specific combination is what this publication places into the public domain as prior art.