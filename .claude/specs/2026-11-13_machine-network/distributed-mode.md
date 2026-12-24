# Distributed mode: one base mechanism in `machine`, tools plug in

**Status:** DRAFT (MACH-171, 2026-12-24). Design only, nothing built, no decision taken. Evidence marks: [V] re-read in code or docs by the author; [U] unverified (word of an owner, or not found).
**PARTIAL:** the delivery algorithm (fan-out, forwarding, retry) is NOT designed here: the user fixed that it is decided after the real-network benchmark (QUEUE-17, comment `4t82uu`). This file settles what does not depend on it: contract, ownership, claim, chain.

## 0. Constraints already decided by the user (MACH-171 comments, 2026-12-23/24)

| # | Constraint | Source |
|---|---|---|
| K1 | `machine` is the single entry point of the distributed mode; queue, task, flow, agent-manager plug in through ONE adapter contract and implement no delivery | comments `ynuzlx`, `dmi3mx` |
| K2 | `machine` assigns ITS OWN message id at its entry point; exactly-once = at-least-once on the wire + persistent local dedupe on that id; a tool's own id travels as opaque payload | `wo54p5`, `4heugt` |
| K3 | Same external event entering through two machines: handling to be proposed (idempotency key supplied by the caller, mapped to one machine id), no dependence on a tool's ids | `4heugt` |
| K4 | Request/response reads of live state on peers, stale/offline peers marked; directed message to one target | `96v16l` |
| K5 | Wake is OFF by default; only a voluntary active-listener registration (business/CLI layer) wakes a machine | `wnvji0`, `t4e2ht` |
| K6 | Catch-up of machines that were offline is wanted (carriers extended to application messages, or another route) | `p1icpn` |
| K7 | Relay design and its real benchmark belong to MACH-171; queue keeps only dedupe on its event id, run-once and the envelope | `l2j52o`, `t3y01l` |
| K8 | End goal (`_coordinator/.claude/docs/work-cluster-goal.md`): a coordinator PC (yoga6 or pc-wfollonier) creates tasks, workers (thinkcentre, mac-m2, others) take them by availability and run them by following a flow; acceptance = a real run across two machines | coordinator message 2026-12-24 |

## 1. Problem and what exists

Today a tool reaches another machine only through `machine run <peer> -- <allowed command>`: point to point, one request/answer, no delivery guarantee, no offline store for application data, no notion of "the whole network".

| Existing piece | What it gives | Evidence |
|---|---|---|
| `machine run` + strict allow list | Directed request/response of one allowed command; 60 s kill, 1 MiB output, stdin up to 512 KiB | decisions 13, 114; `stdin-input.md`; queue `docs/remote.md:3-8` [V] |
| Wake-on-LAN inside `run`/`ping` | A peer with a pinned MAC is woken when unreachable; per-peer settings | decision 62, `wakeConnect.ts:167` [V]; hardware behaviour UNVERIFIED (decision 62, 97) |
| Carriers (MACH-119) | Store-and-forward of admin-signed, sealed DOCUMENTS (kinds `peer`, `policy`, `revocation`, `notice-recipients`, `self-registration`, `aliases`, `admin-key-copy`, `policy-op`); strategy A id-set + signed tombstones; built in-process only | `document.ts:28`, `carry.ts:5-6,90`, `carryRound.ts:106`, `carriers.md` status [V]; no real daemon or second machine run |
| Request notices | Information frames over the peer channel to a recipient list, best effort, lost while offline | decision 83, `request-notices.md` [V] |
| Batch approval | ONE manifest, ONE pending set per machine, one signature | decision 157-163, `batchAllow.ts:47,184` [V] |
| Sender identity | Target command gets `MACHINE_CALLER` and `MACHINE_CALLER_ID` (authenticated peer uuid) | `peerService.ts:1746`, `launch.ts:65` [V] |
| queue `remote` action and `queue wait --remote` | Push an event to one peer; wait for an event on one peer in 50 s slices; at-least-once, "machine has no idempotence" | queue `docs/remote.md:30`; `packages/plugin-remote/src/machineRunner.ts` [V]. First real run yoga6 -> mac-m2 2026-12-24: the push passed, the wait slices were refused (shell mismatch, fixed in the message) (`docs/remote.md:66`) [V as a doc statement, not re-run] |
| task `remote` strategy over `machine` | `task serve --stdio` on the peer, one request per `machine run`; claim with server-side lease | task `CLAUDE.md:102-112,178` [V]; live check "still to do" (`docs/claude/storage-remote.md:87`) |
| flow `remote <machine> <cmd>` | Wraps `machine run` with a grammar | agent-manager research `cross-machine-agents.md` "Facts" [U: flow repo not found on this disk] |
| queue relay design + simulation (QUEUE-10) | Marker `{origin, eventId, hops}`, persistent `origin:eventId` dedupe 7 d, 4 approaches (all, ring, cover, flood), simulation only | queue `.claude/plans/2026-12-23_relay-mode-design.md`, `bench/relay-sim/results/*_summary.md`, `2026-12-24_relay-real-benchmark-plan.md` [V read, not run] |

Fact that shapes everything: no daemon-to-daemon contact exists on its own today; every dial is caused by a human, an admin action or a request notice (`2026-12-24_carriers-contact-triggers.md` section 1) [V].

## 2. Building blocks `machine` offers

| Block | State | Evidence | Gap |
|---|---|---|---|
| Directed message (one target) | exists, as a command | `machine run`; `peerService.ts:839` `deliverFrame` for documents only | no application-message frame: a message is a command the target's admin allowed |
| Request/response read of live state | partly | `machine run` returns stdout/exit code; `requests-list`/`requests-peek` for machine's own data | no generic "ask every peer" call, no per-peer status (`ok / stale / offline / asleep / not allowed`) in machine; agent-manager builds it itself [U] |
| Stale/offline marking | partly | `machine list` reachability probe (decision 86); `machine ping` | not a library call a tool can reuse |
| Fan-out to all peers | missing | admin `distribute` only sends documents to their addressee; queue plans fan-out in queue (`relay-mode-design.md`) | algorithm waits for QUEUE-17 |
| Wake | exists | `wakeConnect.ts:167`, decision 62, `machine wake` | explicit listener registration missing (below) |
| Active-listener registration (interest by event type, wake on arrival) | missing | queue design has `queue relay interest` (proposal) | K5: business/CLI layer decides, machine executes the wake |
| Store-and-forward | partly | carriers store admin-signed DOCUMENTS only (`CARRY_NOT_CARRIED_KINDS`, `carry.ts:80`; envelope signed by the admin key, `carry.ts:90`) | application messages are not admin documents: needs a new kind and a signer other than the admin, or another catch-up route (K6) |
| Exactly-once (dedupe on machine's own id) | missing | `ReplayCache` (`peerService.ts:377`) is a 60 s per-request replay guard; the document applier has a `handled` map (`replication/applier.ts:53`, `documentApply.ts:74`) for document ids; queue states "machine has no idempotence" (`docs/remote.md:30`) | persistent TTL set on a machine-assigned message id, at consumption |
| Message id assignment | missing | document ids are `documentId(stable string)` chosen by the issuer, no origin (`replication-algorithm.md` section 1) | the entry point must assign it (K2) |
| Idempotency key for a duplicated external event | missing | K3 | see D-3 below |
| Sender identity | exists | `peerService.ts:1746` | child process may scrub the env [U, queue-owner]; bound to the authenticated session, not to a payload field |
| Batch approval of allow sets | exists | `batchAllow.ts:184`; mode local machines need a local step (MACH-168, `adminAllowSet.ts`) | one set per machine and per tool; a message-kind right (not a command) does not exist |
| Availability / capacity advert of a worker | missing | presence = relay heartbeat only: "this machine is online" (`relayClient.ts:646`, `relay-api.md:87`) | no field for "free", "busy", "capacity" |
| Audit of distributed traffic | missing | audit chain covers commands and documents | hard rule 8: no payload in the audit |

## 3. Adapter contract (proposed)

A wrapper (queue, task, flow, agent-manager) is a thin package that owns its own data and semantics and calls `machine` for transport. Proposed verbs, all through the entry point chosen in D-1:

| Verb | Meaning | Delivery owner |
|---|---|---|
| `publish(topic, payload, {key?, wake?})` | fan-out to the network, returns the machine id | machine (algorithm TBD) |
| `send(target, topic, payload, {key?, wake?})` | directed message to ONE machine | machine |
| `ask(target or all, topic, payload, {timeout})` | request/response; per-peer result `{status: ok / stale / offline / asleep / not-allowed / old-version, ageMs, body}` | machine |
| `subscribe(topic, handler-command)` | register interest (active listener, K5); machine runs the handler once per machine id, on arrival | machine runs, wrapper decides |
| `register-rights(manifest)` | one set per machine and tool, no per-message right | machine (batch approval) |
| envelope seen by the handler | `{ id, origin (authenticated uuid), topic, payload (opaque JSON, max 64 KiB), receivedAt }` | machine builds, wrapper reads |

Stays in the wrapper: meaning of the payload, its own ids, conflict and ordering rules, run-once of side effects (idempotent on its own id as a second guard), authorization of what a message may do.

Today every `remote` wrapper spawns the `machine` CLI (`machineRunner.ts`, task `plugins/machine/`): contract options are in D-1.

## 4. Per tool: replicated vs local

| Tool | Replicated / distributed | Local | Wrapper owns | Evidence |
|---|---|---|---|---|
| queue | events chosen by config (fan-out), envelope `{origin event id, name, payload}` | subscribers, DLQ, history; dedupe on its own event id stays as second guard | `relay` config, receive command, interest list | `relay-mode-design.md` |
| task | NOT replicated in the recommended design: one authority per project, workers reach it by request/response (`remote` strategy over `machine run`); only a notice "task available" is distributed | task store, revisions, leases | claim, lease, conflict (`409/412 stale`) | task `CLAUDE.md:102-112,178` |
| flow | run requests and results as directed messages; workspaces are allocated on the machine that runs the daemon with absolute paths, so a flow runs wholly on the worker | daemon, sandbox, workspace | worker role, `remote` grammar | factory plan row 5 [U: flow repo not on this disk] |
| agent-manager | NOT replicated: live view by `ask`, reply by `send`; stale rows marked | registry, sessions | `RemoteTransport` replaced by the adapter | `cross-machine-agents.md` option B |
| factory | dispatcher stays single on one machine; work unit `{taskId, sha, kind, args}` -> `{verdict, evidence}` | claims, task status, merge | executor choice | factory plan 2026-11-21 section 4 |

## 5. Work cluster chain: coordinator creates a task, a worker runs the flow, the result returns

States: exists = verified (named test or real run); built = code and tests exist, not run in this setting; missing = nothing. "Unblocked by" names the part of this design that closes the link.

| # | Link | State | Evidence | Unblocked by |
|---|---|---|---|---|
| 1 | Task created on the coordinator | exists | `task new`/`task` CLI in daily use; github strategy "Verified live" (factory plan row 1) | none needed |
| 2 | Allow entries for the tools on each worker, one set per machine | built | `machine batch-allow` [V help, agent-manager doc]; real use on mac-m2 by queue test approval prepared (`2026-12-24_remote-real-test-approval.md`); pc-wfollonier local-mode step (MACH-168) | `register-rights` unifies queue + task + flow in one manifest |
| 3 | Worker reachable, asleep worker woken | built | `wakeConnect.ts:167`; decision 62 hardware UNVERIFIED; WoL "about 8 s" is queue-owner's word [U] | K5 registration (D-5) |
| 4 | Worker says it is available (presence + capacity) | missing | presence only (`relayClient.ts:646`); no capacity field | block "availability advert" (D-4) |
| 5 | Task reaches the worker (read the backlog) | built | task `remote` over `machine run` + `task serve --stdio` (`CLAUDE.md:102-112`); live check not done (`storage-remote.md:87`) | `ask` with per-peer status; no replication needed under D-1 option A |
| 6 | Worker is told "a task is available" (hint, not correctness) | built, one real push | queue `remote` action; real push yoga6 -> mac-m2 passed 2026-12-24 (`docs/remote.md:66`) | `send`/`publish` with machine id (exactly-once) |
| 7 | ONE worker claims | built, local/fake only | `task claim`, lease, `task next --as` (`CLAUDE.md:178`); not verified over a real peer; github claim is last-write-wins (factory plan) | D-1 (claim semantics) |
| 8 | Worker runs the flow in its own sandbox | partly | sbx on mac-m2 verified (FLOW-73, 17/17, graphical session needed); flow daemon + factory repo on mac-m2 MISSING (factory plan rows 5, 6, 8) | outside machine; flow-owner |
| 9 | Result written back and the coordinator notified | missing | factory plan rows 10, 11; result write = task update over `remote` (built, see 5) | `send` back + `ask` |
| 10 | Exactly-once consumption of the hint on each machine | missing | queue states no idempotence (`remote.md:30`) | machine id + dedupe (D-2) |
| 11 | Real run across two machines (acceptance) | missing | none | whole chain |

Flow plans: the flow repo is not under `C:/Workspace_Tooling` (listed folders: agent-fleet, agent-manager, app-core, factory, machine, orchestrator, project, queue, task ...); no flow plan mentioning machine/distributed was found. Marked unknown, not assumed.

Reading: under claim option A (D-1) the chain needs from machine only `ask` with per-peer status, `send` with machine id + dedupe, the capacity advert and rights unification; it needs NO replication of tasks and NO fan-out algorithm, hence it does not wait for QUEUE-17.

## 6. First decision

### D-1. Claim semantics: who decides that ONE worker owns a task

**Context.** The goal is a coordinator that creates tasks and several workers that take them. Exactly-once delivery (K2) guarantees each MACHINE consumes a message once; it does not guarantee that only ONE machine acts on a task. Two idle workers that both see "task available" will both start unless something designates one. Every other open design point depends on this answer: if tasks are replicated and claimed by consensus, the base needs multi-writer state, ordering and conflict rules; if one place decides, the base only needs request/response and notification. The three alternatives I considered first were claim semantics, the entry point (CLI verb, daemon API, library) and who owns the id; the entry point and the id only matter once we know whether the unit of distribution is a replicated event or a request to one authority, and the algorithm is deliberately postponed (QUEUE-17), so claim semantics is the one that fixes the unit and is independent of the benchmark.

**Facts.** task already implements claim with server-decided time and a lease, over any storage, including `remote` through `machine run ... task serve --stdio` [V `CLAUDE.md:102-112,178`]; not verified over a real peer. A GitHub claim is last-write-wins (factory plan). factory decided one control plane and stateless work units (factory plan 2026-11-21 section 4). Scenario 2 of the user ("A creates/reads/updates tasks replicated across the network, any agent picks one up") is multi-writer shared state [comment `2duwh8`].

**Options.**

| Option | What it does | Pro | Con | Security |
|---|---|---|---|---|
| A. Single authority per task project | Tasks stay on the coordinator; a worker claims by request/response to it (`ask`, `task claim` with lease and revision); "task available" is a hint (`send`/`publish`), workers also poll when awake | Uses built code; atomic by construction; no ordering or conflict rules; works with an offline worker (it asks when awake); needs no fan-out algorithm | Coordinator offline = nothing to claim (acceptable: it creates the work); authority is a master for that project (not for machine; P-6 concerns administration); scenario 2 "tasks replicated" is not served | A worker holds one allow entry on the coordinator (T-03 blast radius: any peer with the entry can claim or read); no new right class; hard rule 3 intact |
| B. Coordinator assigns | Workers advertise availability; the coordinator picks one and sends a directed message; no claim | Simple claim (nobody races); easy to audit | The coordinator "picks a machine" (the user wants workers to take); stale availability sends work to a sleeping or busy box; needs capacity advert and an ack before it is safe | Directed message needs a message right on the worker |
| C. Replicated tasks, distributed claim | Tasks replicated to every machine; a claim is a multi-writer write resolved by a deterministic rule (lowest id wins, or lease + clock) | Serves scenario 2; coordinator may be offline | Highest cost: conflict rule, clocks (T-52 skew), partitions double-run a task; needs the algorithm that is not yet decided; no existing code | A forged or replayed claim steals work; needs signed claims (new signer, hard rule 4 review) |
| D. Adopt the forge as authority | The GitHub/GitLab issue is the task; claim = assignee write with the revision (existing strategies) | Exists, no machine involvement, factory already uses it | Last-write-wins on GitHub (no atomic claim); needs a token on every worker (not decided with the user); not available offline | Token on each worker widens the secret surface |

**Recommendation: A.** It is the only option built end to end in the sibling (task claim + `remote` over `machine`), it does not depend on the undecided algorithm, it makes the first real two-machine run possible with existing code plus `ask` and `send`, and it keeps the exactly-once block (D-2) needed only for hints, where a duplicate is harmless. Ordering of the follow-ups: D-2 (who owns the id: machine, at the entry point, K2), D-3 (idempotency key, K3), D-4 (availability advert), D-5 (listener registration and wake), D-6 (entry point), D-7 (extend carriers to messages). Scenario 2 (replicated tasks) is parked, not rejected: option C can be raised again after QUEUE-17.

**Unblocks:** chain links 5, 7, 9, 11; fixes the unit of distribution (a message or a request, never replicated task state) for D-2 and D-6.

## 7. Next decisions (not raised yet)

| Id | Question | Why after D-1 |
|---|---|---|
| D-2 | Machine id: assigned at the entry point, persistent dedupe set with TTL (7 d like queue, longer than any sleep) at consumption | Needs the unit (message) |
| D-3 | Same external event through two machines: optional caller-supplied idempotency key mapped to one machine id; options: key in the envelope, first-writer-wins registry on a home machine, none (tool dedupes) | Needs D-2 |
| D-4 | Availability advert: field in the signed address record or a dedicated ask; freshness bound | Needs D-1 option |
| D-5 | Active-listener registration: who stores it, who wakes (any holder, K5) | Needs D-2 |
| D-6 | Entry point: CLI verb (matches the 4 existing wrappers), loopback daemon API, or library | Reversible, packaging |
| D-7 | Catch-up of the offline: extend carriers to application messages (new kind and signer) or pull from an awake peer | Needs the algorithm (QUEUE-17) |

## 8. Threat model check (threat-model.md, hard rules)

- Rule 3 (command only if allowed): preserved if a message is delivered by running an allowed handler, not a new execution path. A message kind with its own right is a new class and needs a threat-model revision (section 9 phase 2 gate lists queue origin prefix, cli subscribers, flow peer-controlled `flowRef`, task shared token).
- Rule 4 (widening needs a signature): a subscription or a manifest widens rights only through the admin-signed allow set; machine must never grant a message right from a message.
- Rule 8 (no secret or payload in the audit): the audit records message id, topic, size, never the payload.
- Rule 11: application messages that transit a carrier must be sealed to the addressee like documents.
- P-1, P-4, P-5: a handful of machines; only the human widens rights.

## 9. Not verified

- Flow repo and its plans: not found on this disk; link 8 beyond sbx is from the factory plan only.
- `task claim` and the `remote` strategy over a real peer: live check still to do (task docs). `queue wait` on mac-m2: refused in the first real run, not re-run.
- Whether a child process sees `MACHINE_CALLER_ID` in practice (queue-owner flagged it [U]).
- Wake timing on real hardware (decision 62, 97); "about 8 s" is a report.
- The real-network benchmark (QUEUE-17) has not run; simulation numbers are queue's, not re-checked.
- Nothing in this file was run; no peer was contacted.
