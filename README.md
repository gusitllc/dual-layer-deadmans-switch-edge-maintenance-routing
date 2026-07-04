# Dual-Layer Dead-Man's Switch for Edge Maintenance Routing

**Public prior-art disclosure + clean-room reference implementation.**

This repository publishes a fail-closed mechanism that guarantees a **maintenance page cannot outlive the deploy that raised it**. It is a *defensive publication*: it exists to establish dated, enabling public prior art so that the disclosed mechanism stays free for everyone to use and **cannot be patented out from under the community**.

> Author: **Gustavo Assuncao, PhD** · Publisher: **Gus IT LLC (Florida, USA)** · Publication date: **2026-07-03** · Version 1.0

---

## The problem in one paragraph

Taking a site into maintenance during a deploy is easy. Getting it reliably *back out* is the failure mode nobody plans for: the deploy process is the single thing that owns the "turn it back on" step, and it is exactly the thing most likely to be `SIGKILL`'d, lose power, hang and get abandoned, or be preempted. When it dies, the site is stuck on a maintenance page while the app itself is perfectly healthy — a self-inflicted outage.

## The mechanism in one paragraph

Engaging maintenance commits two facts atomically: the **edge route** is repointed (app backend → maintenance backend), and a **TTL-stamped deploy-lock intent record** is written. Recovery runs through **one idempotent `ensure-off` verb** invoked from **three independent layers**: an in-band `EXIT/INT/TERM` trap (fast path), the verb itself (the brain), and an out-of-band watchdog CronJob (the dead-man's switch). The verb reads the **actual observed** edge route, **defers** while the lock is unexpired (a deploy is genuinely in progress), and **force-restores** route + in-app flag + deletes the lock when the lock is absent or expired. Because the TTL is **derived to outlast the worst-case rollout** (`TTL ≥ R + M`), an in-progress deploy is *provably never exposed early*; because the watchdog runs every `P` minutes, a forgotten/crashed maintenance state self-heals within `TTL + P`.

## Why this repo exists (prior-art purpose)

Publishing this disclosure — dated, enabling, and public — creates prior art over the mechanism. That means: nobody can later obtain a patent on "a TTL-stamped deploy-lock reconciled against observed edge-route state with a shared idempotent restore verb and a TTL-outlasts-rollout non-interference guarantee," because it is already described here in full, with working reference code. Defensive publication is the deliberate, lower-cost alternative to patenting when the goal is *freedom to operate for all*, not exclusivity.

## What's inside

| Path | What it is |
|------|-----------|
| `DEFENSIVE-PUBLICATION.md` | The full ~5,000-word disclosure: mechanism, data model, worked example, 4 diagrams, prior-art delta, and 17 claims |
| `docs/FIGURES.md` | The Mermaid diagrams with captions |
| `docs/PRIOR-ART.md` | Real references, a delta table, and the honest novelty nub |
| `docs/OPEN-SOURCE-APP.md` | How the reference maps to an open-source app + an AKS deployment sketch |
| `src/core.js` | Storage-agnostic reconcile engine (the verb) |
| `src/cluster-stub.js` | In-memory fake cluster — no network, no credentials |
| `src/example.js` | Runnable offline demo of all three scenarios |
| `src/schema.sql` | Optional SQL-backed intent-record variant |
| `src/README.md` | Clean-room notice + files table |

## Run the demo (offline, zero dependencies)

```bash
node src/example.js
```

Requires only Node.js (ESM). No packages to install, no cloud, no secrets. It drives `core.js` against `cluster-stub.js` and prints the DEFER / RESTORE / NOOP outcome for the happy path, the dead-deployer (SIGKILL/power-loss) path, and the abandoned-hang path — demonstrating that early exposure is impossible and that stranding is bounded by `TTL + P`.

## Key properties (claimed and demonstrated)

- **No early exposure.** Every watchdog tick during a legitimate deploy observes an unexpired lock and defers. Guaranteed by `TTL ≥ R + M`.
- **Bounded stranding.** After a dead deploy, the site returns within `TTL + P`.
- **One verb, three callers.** Human, trap, and watchdog make byte-identical decisions.
- **Observed-state-first.** The verb never trusts a cached belief — it reads the live route, so it is correct even when the controlling process is gone.
- **Fail-closed ordering.** The lock is written *after* the route flip, so a crash in between restores toward the site being *up*.

## Design notes worth stealing

- Do **not** source the watchdog image from a registry that can be purged — an `ImagePullBackOff` watchdog silently disarms the switch.
- Keep image build + prepull **outside** the maintenance window so the TTL only covers the rollout.
- Verify the maintenance backend is **Ready before repointing** — never fail open onto an unready page.

## License

Dual-licensed:

- **AGPL-3.0-or-later** — free/open use under the AGPL's terms (including its network-use copyleft).
- **Commercial license** — available from **Gus IT LLC** for use outside AGPL terms.

Choose either. For commercial terms, contact **gus@gusit.de**.

## Trade-secret placeholders

Empirically-tuned production constants (the exact safety margin `M`, the exact watchdog period, and the exact worst-case rollout envelope) are withheld as `[WITHHELD — trade secret]`. The *relationships* that make the mechanism work (`TTL ≥ R + M`, stranding `= TTL + P`) are disclosed in full and are all you need to practice it.

---

*This is a defensive publication. It is intended to be found, cited, and relied upon as prior art. Please do.*