# Distributed mode: one base mechanism in `machine`, tools plug in

**Status:** DRAFT (MACH-171, 2026-12-24). Steps 1 to 4 of section 9 are BUILT as pure code (commit 93da9dc), NOT wired to daemon, carriers or CLI, signatures in tests are fake-checked by an injected verifier; steps 5 to 8 not started. D-1 DECIDED by the user (2026-12-24): replicated state + quorum claim. Sections 6 to 9 are a proposal: technical choices are marked TECH (the author decides, reversible), product questions PRODUCT (the user decides, section 8). Evidence marks: [V] re-read in code or docs by the author; [U] unverified (word of an owner, or not found).
**PARTIAL:** the delivery algorithm for events (fan-out, forwarding) is NOT designed here: decided after the real-network benchmark (QUEUE-17, comment `4t82uu`). Replicated state and claim do not need it: at 3 to 5 machines they use direct pairwise sync (section 6.4).

## 0. Constraints already decided by the user (MACH-171 comments, 2026-12-23/24)

| # | Constraint | Source |
|---|---|---|
| K1 | `machine` is the single entry point of the distributed mode; queue, task, flow, agent-manager plug in through ONE adapter contract and implement no delivery | comments `ynuzlx`, `dmi3mx` |
| K2 | `machine` assigns ITS OWN message id at its entry point; exactly-once = at-least-once on the wire + persistent local dedupe on that id; a tool's own id travels as opaque payload | `wo54p5`, `4heugt` |
| K3 | Same external event entering through two machines: handling to be proposed (idempotency key supplied by the caller, mapped to one machine id), no dependence on a tool's ids | `4heugt` |
| K4 | Request/response reads of live state on peers, stale/offline peers marked; directed message to one target | `96v16l` |
| K5 | Wake is OFF by default; only a voluntary active-listener registration (business/CLI layer) wakes a machine. K5b (D-K5b, 2026-12-25): a sender holding a message right for a machine that has a wake setup on THIS machine may wake it before delivering; rate-limited (`wakeRatePerHour` in `wake-settings.json`, default 6 per hour and per target), audited in `wake-audit.log`, never by a carrier (D-C18) | `wnvji0`, `t4e2ht` |
| K6 | Catch-up of machines that were offline is wanted (carriers extended to application messages, or another route) | `p1icpn` |
| K7 | Relay design and its real benchmark belong to MACH-171; queue keeps only dedupe on its event id, run-once and the envelope | `l2j52o`, `t3y01l` |
| K8 | End goal (`_coordinator/.claude/docs/work-cluster-goal.md`): a coordinator PC (yoga6 or pc-wfollonier) creates tasks, workers (thinkcentre, mac-m2, others) take them by availability and run them by following a flow; acceptance = a real run across two machines | coordinator message 2026-12-24 |
| K9 | D-1: through the command-distribution protocol of `machine` (the "wrapper plugin"), task/flow/queue share a machine's state with the others of the network; an assigned or claimed task is valid once the network has validated it (quorum). No single authority. `task serve` pull model = interim only | user, relayed 2026-12-24 |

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

A wrapper (queue, task, flow, agent-manager) is a thin package that owns its own data and semantics and calls `machine` for transport. Proposed verbs, all through the entry point of D-6 (not decided). State verbs (`state.put/get/watch`, `claim`) are added in section 6:

| Verb | Meaning | Delivery owner |
|---|---|---|
| `publish(topic, payload, {key?, wake?})` | fan-out to the network, returns the machine id | machine (algorithm TBD) |
| `send(target, topic, payload, {key?, wake?})` | directed message to ONE machine | machine |
| `ask(target or all, topic, payload, {timeout})` | request/response; per-peer result `{status: ok / stale / offline / asleep / not-allowed / old-version, ageMs, body}` | machine |
| `subscribe(topic, handler-command)` | register interest (active listener, K5); machine runs the handler once per machine id, on arrival | machine runs, wrapper decides |
| `register-rights(manifest)` | one set per machine and tool, no per-message right | machine (batch approval) |
| envelope seen by the handler | `{ id, origin (authenticated uuid), topic, payload (opaque, max 16 KiB before sealing; whole signed message max 32 KiB), receivedAt }` | machine builds, wrapper reads |

Stays in the wrapper: meaning of the payload, its own ids, conflict and ordering rules, run-once of side effects (idempotent on its own id as a second guard), authorization of what a message may do.

Today every `remote` wrapper spawns the `machine` CLI (`machineRunner.ts`, task `plugins/machine/`): contract options are in D-1.

## 4. Per tool: replicated vs local

| Tool | Replicated / distributed | Local | Wrapper owns | Evidence |
|---|---|---|---|---|
| queue | events chosen by config (fan-out), envelope `{origin event id, name, payload}` | subscribers, DLQ, history; dedupe on its own event id stays as second guard | `relay` config, receive command, interest list | `relay-mode-design.md` |
| task | REPLICATED (D-1): spec, cancel, claim, result are keys of the `task` namespace (section 6.2); the `remote` strategy over `machine run` is interim only | local task store stays the working copy; wrapper maps keys to its records | meaning of fields, mapping of a spec to a local flow by NAME | task `CLAUDE.md:102-112,178` |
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
| 5 | Task reaches the worker (read the backlog) | built | task `remote` over `machine run` + `task serve --stdio` (`CLAUDE.md:102-112`); live check not done (`storage-remote.md:87`) | replicated `task` namespace (6.2); the `remote` read is interim |
| 6 | Worker is told "a task is available" (hint, not correctness) | built, one real push | queue `remote` action; real push yoga6 -> mac-m2 passed 2026-12-24 (`docs/remote.md:66`) | `send`/`publish` with machine id (exactly-once) |
| 7 | ONE worker claims | built, local/fake only | `task claim`, lease, `task next --as` (`CLAUDE.md:178`); not verified over a real peer; github claim is last-write-wins (factory plan) | quorum claim (6.3), P-1 quorum size (section 8) |
| 8 | Worker runs the flow in its own sandbox | partly | sbx on mac-m2 verified (FLOW-73, 17/17, graphical session needed); flow daemon + factory repo on mac-m2 MISSING (factory plan rows 5, 6, 8) | outside machine; flow-owner |
| 9 | Result written back and the coordinator notified | missing | factory plan rows 10, 11; result write = task update over `remote` (built, see 5) | result key of the winning epoch (6.2), replicated back |
| 10 | Exactly-once consumption of the hint on each machine | missing | queue states no idempotence (`remote.md:30`) | machine id + dedupe (D-2) |
| 11 | Real run across two machines (acceptance) | missing | none | whole chain |

Flow plans: the flow repo is not under `C:/Workspace_Tooling` (listed folders: agent-fleet, agent-manager, app-core, factory, machine, orchestrator, project, queue, task ...); no flow plan mentioning machine/distributed was found. Marked unknown, not assumed.

Reading: under D-1 the chain needs from machine the replicated key store, the quorum claim, `send` with machine id + dedupe (hints), the capacity advert and rights unification. It needs NO fan-out algorithm (direct pairwise sync at 3 to 5 machines), hence it does not wait for QUEUE-17.

## 6. D-1 DECIDED (user, 2026-12-24): replicated state, quorum claim

Option family C of the earlier analysis (replicated tasks, distributed claim). Superseded and kept as history: the earlier recommendation A (one authority per task project, claim by request/response to it, hints only) and the alternatives B (coordinator assigns) and D (forge as authority). They are not rejected on merit; the user chose no single authority (P-6 in spirit).

### 6.1 Generic building blocks (common to every option) [TECH]

| Block | Choice | Reason |
|---|---|---|
| Message kind | NEW envelope family `machine/app-message/v1`, not a new admin document kind | Carriers' documents are signed by the admin key (`carry.ts:90`); the admin key needs the human's passphrase and P-5 forbids agents from using it |
| Signer | The ORIGIN MACHINE's identity key (the key that already authenticates it on the peer channel) | Verifiable by any machine holding the registration; revoked origin refused (grow-only revocation list) |
| Sealing | Sealed to the addressee when it travels through the relay inbox or a carrier (rule 11); one sealed copy per addressee (3 to 5 machines). Over the peer channel it is already encrypted (rule 6) | Rules 6, 11 |
| Authorization | Signature proves WHO; the RIGHT to send topic X to this machine comes only from the receiver's admin-signed manifest (`register-rights`). A message never creates, widens or implies a right | Rules 3, 4; P-5 |
| Delivery to the wrapper | Receiver runs the wrapper's registered local handler; no remote command, no new execution path | Rule 3 |
| Id | `machine` assigns `<originUuid>:<random 128 bit>` at the entry point; a caller idempotency key, if given, is hashed into the id (same key from the same origin = same id) | K2; random, so no counter to lose on restore (finding of `replication-algorithm.md`, strategy B) |
| Dedupe | Persistent set of ids, kept until max(`handledAt` + 7 d, `notAfter` + 2 skews); checked at consumption, before the handler. Cap 4096 live ids: a full store REFUSES a new id loudly (forgetting a live id would run its handler twice). One allowed origin can fill it and starve the others: per-origin quota, step 5b | K2 |
| Offline outbox | Sender keeps a message until the addressee's signed ack or expiry (cap 1024, full = loud refusal, retry 60 s doubling to 1 h). The ack is signed by the addressee of THAT message (key looked up for the message `to`, never for the ack's claimed signer); carriers (online third machines) hold sealed copies as for documents. Retries ride the existing contact triggers (a daemon never dials by itself, `carriers-contact-triggers.md`) | K6 |
| Async result | `send` returns the id at once; the answer is a message with `inReplyTo`. `machine run` stays the synchronous path | Scope of `machine run` (60 s) |
| Audit | Id, topic, size, origin, outcome; never the payload | Rule 8 |

**Guarantee, stated honestly.** "Exactly-once" here means at-least-once on the wire + dedupe on the id + an `in-doubt` state. The id is recorded as `started` BEFORE the handler runs (at-most-once across a crash): a crash between `started` and `done` cannot be told from a handler that never ran, so the id is reported `in-doubt` and the handler is NOT run again; the sender keeps the message until expiry. A handler that throws releases the id (retry runs it again). What happens to an `in-doubt` message (acked or not) is PRODUCT question P-4.

State writes (6.2) and votes (6.3) are not outbox messages: state travels by pairwise sync (6.4) and votes are live requests (a vote for an offline machine is meaningless).

### 6.2 Replicated task state on the convergent per-key model [TECH]

Same fold as `convergent-policy-model.md`: write `{key, put|remove, at, wid}`, greatest `(at, restriction first, wid)` per key wins, `remove` is a tombstone kept 31 days, admission looks at the write alone (signature, origin registered and not revoked, `at` at most 120 s ahead, window at most 30 days), never at the store. Differences: the signer is the origin machine key, not the admin; the namespace is `task`; one extra admission rule for claims (6.3), also a function of the write alone.

| Key | Written by | Content | Effective value |
|---|---|---|---|
| `task/<tid>/spec` | creator (any machine allowed to) | title, flow NAME, args, priority; max 16 KiB | latest put |
| `task/<tid>/cancel` | any allowed machine | reason | present = cancelled |
| `task/<tid>/claim/<epoch>/<worker>` | the claimant | `{epoch, worker, claimedAt, leaseUntil, grants[], voter ack}` (6.3) | winner: highest ADMISSIBLE `epoch`, then lowest `(claimedAt, wid)`; a renewal keeps `claimedAt` and `wid` |
| `task/<tid>/result/<epoch>/<worker>` | that worker | verdict, evidence ref; max 16 KiB | counts only from the winning worker of the winning epoch; every other result is an orphan, shown, never applied |

One key per `(epoch, worker)` because with a single claim key the generic "greatest `(at, wid)`" order lets the loser's later renewal overwrite the winner, and a result keyed by epoch alone lets the same-epoch loser overwrite the winner's. Status is DERIVED by the fold, never written (an old "running" can never overwrite a "done"): `cancelled` if cancel; `done` if the winning epoch has a result; `claimed` if a winning claim has `leaseUntil` in the future; else `open`. Task id: random 128 bit, or the hash of the idempotency key (K3: the same external event entering by two machines writes the same key with the same content, which merges to one task; D-3 mostly disappears for tasks). `task/<tid>/*` of a done or cancelled task is forgotten 31 days after the last write; winners of open tasks are never forgotten.

The generic store and fold live in `machine-core` (pure). The `task` admission rule (claim proof) lives there too, not in the wrapper: it is crypto and rights code (P-7, hard rules). The wrapper owns only key semantics and the mapping spec -> local flow.

### 6.3 Quorum claim [TECH unless marked]

**Meaning of "validated by the network".** A claim is admissible only if it carries `K` signed grants from `K` distinct, non-revoked machines of the network list. Anyone can re-check the proof, so no machine trusts the claimant's word. Claimant's own grant counts.

**Flow.** (1) The claimant picks `epoch = highest known epoch + 1` and sends a live `claim-request {tid, epoch, claimant, leaseUntil}` to every reachable machine. (2) A voter grants only if: the claimant is registered and holds the `task` right on this voter (otherwise it answers `not-allowed` with the allow command to run, P-2); the task is open or its lease expired (+ 120 s); and it has not granted this `(tid, epoch)` to another claimant. The grant is persisted BEFORE it is sent, and is signed over `(tid, epoch, claimant, voter, leaseUntil)`. (3) With `K` grants the claimant writes the claim key; sync spreads it. (4) Fewer than `K` reachable: `no-quorum`, said with the reachable and asleep machines and the wake command. An offline machine is ABSENT: it is neither a yes nor a no, and it counts for nothing, except in the denominator of strict majority (P-1).

**Assignment.** "Assigned" is an invitation: the coordinator sends a directed message "claim t"; the worker runs the same claim. The worker's own grant is its acceptance. No second protocol.

**Quorum size.** SUPERSEDED: `K` is REMOVED (message-rights manifest has no `k`, the `k` verb is gone). Machine ignores task claims (they belong to the `task` layer above); the ordered log decides with the strict majority of the AWAKE machines (reached-set majority, D-LOG-10), never a fixed number. The text below is the historical claim design, no longer built (taskClaim.ts removed).

**Lease [TECH].** `L` = 10 min, renewed every 3 min by the worker with a newer put of the same claim key (same epoch, same worker, same `claimedAt`). A renewal carries the ORIGINAL `K` grants plus a FRESH voter ack, and `leaseUntil` <= the newest valid grant + 600 s. Without a fresh ack an isolated worker could extend its own lease while voters regrant at the old one: double work (an earlier "renewal needs no new quorum" text was unsafe). A voter refuses any other grant for that epoch, and for the next epoch until `leaseUntil` + 120 s. The worker treats its own lease as lost at `leaseUntil` - 120 s; voters regrant at `leaseUntil` + 120 s: the 240 s gap absorbs the decided skew bound (not re-asked). A worker that sleeps or dies loses the task after at most `L` + 120 s; a flow longer than that must keep renewing. Accepted availability cost: a voter that granted but never saw the claim written (claimant died before the write) refuses epoch + 1 for 600 + 120 s, so a failed claim can block the task for up to 12 min.

**Two simultaneous claims, same epoch.** Possible when `K` is below a strict majority (two disjoint voter sets). Both are admissible (different keys, 6.2); the fold keeps the lowest `(claimedAt, wid)`, same on every machine, whatever the arrival order. The loser sees it at its next sync (at most one lease renewal period) and applies P-3.

**Partition bound (double work).** With a strict majority of all machines no double claim exists (two majorities intersect, and a voter grants once per epoch). Below it, double work lasts at most until the two sides sync, and is bounded by: (a) fencing: a result carries its epoch and counts only for the winning epoch, so a stale worker cannot overwrite; (b) idempotent work units: the wrapper names the flow run by `(tid, epoch)`; (c) the lease: an isolated worker stops at `leaseUntil` - 120 s unless it renews, and renewal needs a reachable voter.

**Clocks.** Trusted and reliable, 120 s skew rule (decided, not re-asked). Leases and `at` use the same wall clock as the policy model; no new assumption.

**Claim by a machine not in the allow list.** Refused by each voter at grant time with `not-allowed` naming the allow command. A claim that nevertheless arrives with enough grants (grants given by voters whose allow set differs) is admissible: admission cannot read the local allow set without breaking convergence (policy model rule 7). `not-allowed` is therefore NOT a function of the write alone: machines whose allow sets differ can derive different winners for the same writes. `machine status` must surface it (the machine, the claim it refused, the allow command): TODO step 7b. It is the one place where the fold is not purely convergent; to review against `convergent-policy-model.md` rule 7.

### 6.4 State sync and catch-up (answers D-7 for state) [TECH]

Pairwise anti-entropy over the peer channel: on contact each side sends a summary `key -> (at, wid)` (small at home scale) and then the writes the other lacks; every new local write is pushed to the awake peers at once (full mesh, 3 to 5 machines; no fan-out algorithm). A machine asleep for more than 30 days still converges, because state is compared, not replayed from messages. Carriers and the outbox serve only directed messages (hints, replies). Cost to measure in the plan: summary size with the 64 KiB frame, per-origin write rate cap, key count cap.

## 7. Options that remained open, with a recommendation

| Question | Options | Recommendation | Kind |
|---|---|---|---|
| Where does the fold live | (a) generic store + `task` admission in `machine-core`; (b) wrappers implement their own fold over opaque messages | (a): one tested implementation of crypto-adjacent code, wrappers stay thin (K1) | TECH |
| Signer of writes | (a) origin machine key; (b) admin key; (c) a new per-tool key | (a): no new secret, no passphrase on agents (b), no new key to protect (c) | TECH |
| Votes stored and spread as state | (a) live request/response, proof inside the claim; (b) votes as replicated keys | (a): votes are only useful live, (b) grows state with every attempt | TECH |
| Status stored vs derived | derived | derived: a stored status can be overwritten by an older write | TECH |
| Entry point (D-6), availability advert (D-4), listener registration (D-5) | unchanged from the earlier list | after P-1 to P-3 | TECH |

## 8. Product decisions for the user, in order

### P-1. How many machines must agree before a task is yours

**Context.** The network has 4 machines today (yoga6, pc-wfollonier, thinkcentre, mac-m2) and some are often asleep. When a worker takes a task, other machines must confirm it, so that two workers do not both run the same task. The number that must confirm decides two things at once: how often a task can be run twice by mistake, and whether work can start when only two machines are awake. A machine that is asleep cannot confirm: it counts as absent, not as a refusal. Waking machines on purpose is off by default, as you decided.

**Options.**

| Option | Rule | Pro | Con |
|---|---|---|---|
| 1. Strict majority of all registered machines | 3 of 4, 3 of 5, 2 of 3 | A task is never claimed twice (two majorities always share a machine). Simplest guarantee to explain | With 4 machines and only yoga6 + mac-m2 awake, nothing can be claimed: the coordinator and one worker are not enough. Each machine added raises the bar. The first real two-machine run cannot pass until a third machine is awake |
| 2. Fixed small quorum of 2 | The worker plus any one other machine | Works with exactly two machines awake (the real run you want). Easy to explain. Number can be raised later (signed setting) | If the network is cut in two halves that are both awake (rare: a relay link between them is normal), each half can give a task to a different worker: double work. Bounded: the result of the loser is discarded, the loser stops within about 10 minutes |
| 3. Majority of a voting group you name | e.g. the 3 machines usually on; others are workers only, they ask the group | Never claimed twice, and availability is predictable | One more signed list to maintain (admin passphrase); a worker outside the group needs 2 of the group awake; the choice of who votes is yours to revisit each time machines change |
| 4. Majority of the machines reachable right now | (rejected) | None that holds | In a cut network each half believes it is the whole network: it is option 2 without the bound, and indistinguishable from a quiet network |

**Checked against the threat model.** Options 1 to 3 keep hard rule 4 (the number and the voting group are signed by the admin; a message can never change them) and P-5 (only the human sets them). All options rely on trusted machines (user premise P1): one hostile machine with a valid key can always claim an open task and starve it, whatever the number; a revoked machine's grants and claims are refused. Option 2 widens nothing but, with a stolen key, one extra colluding or tricked machine is enough to claim. Fencing means a wrong claim cannot overwrite a result of the winning epoch.

**Recommendation: option 2 now** (K = 2, a signed number), because it is the only one that lets the yoga6 + mac-m2 run pass with the machines you actually keep awake, the double-work window needs a split network in which both halves are awake, and the cost of that window is bounded and visible. Move to option 1 or 3 if double runs are ever seen; the claim format does not change (only `K`).

### Decided 2026-12-25 by the user (P-1 and P-2 are closed; the recommendation above is SUPERSEDED)

**P-1 (user: "quorum = plus de la moitié des machines du réseau connectées, histoire d'assurer le consensus et empêcher un consensus opposé en même temps").** A claim passes with signed grants from a STRICT majority (more than half) of the machines of the network, the claimant's own grant included; there is no fixed number and no `k` setting (`quorumK` returns the majority of the network size; the `k` of the message-rights manifest is dropped from the claim rule: TODO in code). Consequences written by the machine owner:
- **The network** = the enrolled, non-revoked machines of the active network, read from the signed directory at claim time; a removed or revoked machine leaves the count at once, a newly enrolled one joins it.
- **Needed grants** = floor(N/2)+1: 3 machines need 2, 4 need 3, 5 need 3.
- **Fewer machines awake than needed:** the claim does not fail: it waits in the state `waiting-for-quorum`, which names the machines asleep and the number still missing; the daemon wakes the asleep machines that have a configured wake (block B), retries with the lease rules, and ends with the plain failure `no-quorum` only after the claim window.
- **Opposite consensus is impossible:** two majorities always share a machine, which grants each (task, epoch) once. Partition 2/2 of 4: nobody claims. Partition 3/1: the side of 3 claims, the side of 1 cannot. To be proven in the simulation S3.
- **Known risk, to test in S3:** two machines whose directories differ during an enrolment or a revocation compute different N; the majority intersection then is not guaranteed until the directories converge. Mitigation to design: the grant carries the directory version it counted and a voter refuses a claim computed on a different member list.
- Cost, stated: with 4 enrolled, a claim needs 3 awake (the claimant and 2 others); with yoga6 + mac-m2 only awake nothing is claimable, so the first real run uses the direct send (decision D-171-A), not a claim.

**P-2.** Every machine holds every task and result ("distributed = everyone"). Private tasks are not built.

**P-3.** Default, not asked: the loser stops at its next step and keeps what it produced as a labelled orphan, never used as the result.

### P-4. What happens to a message left `in-doubt` after a crash (decided by the coordinator 2026-12-25: do not ack, show it, the user reruns)

The handler may or may not have run. Options: (a) ack it, never rerun: no double effect, a lost effect is possible and silent unless shown; (b) do not ack, show it in `machine status`, a human or the wrapper decides, the sender keeps it until expiry (up to 30 days) and the addressee sees it again on each retry; (c) rerun it: double effect possible, wrappers must be idempotent on their own id. Recommendation: (b) for now (no silent loss, no double effect), (c) per topic later for wrappers that declare themselves idempotent. One question for the user.

### P-2. Which machines hold the content of tasks (asked after P-1)

Replication puts every task spec and result on every machine of the network, including the work laptop. Options: all machines; only machines the human marks as task machines; tasks marked private stay on their creator. Recommendation and context to be written when P-1 is answered.

### P-3. A worker loses its task (asked after P-2)

When a lease is lost or a lower claim wins, the running flow can: stop at once; finish and be discarded; finish and be kept as an orphan result for a human to read. Recommendation and context to be written when P-2 is answered.

## 9. Plan

Effort share is a relative estimate by the author, not measured. Each step is test first; the first failing test is named. Order is dependency order.

| # | Step | First failing test | % | Status |
|---|---|---|---|---|
| 1 | `app-message` envelope: build, sign (origin key), seal, verify, refuse unsealed or revoked origin | `appMessage.test.ts` "refuses a message that is not sealed to its addressee" | 8 | built |
| 2 | Id at entry, persistent dedupe at consumption, outbox with signed ack and expiry | `appMessageDedupe.test.ts` "the same id delivered twice runs the handler once, also after a store restart" | 10 | built |
| 3 | Replicated key store: signed writes, fold, tombstones 31 d, admission, summary + diff for sync | `replicatedStore.test.ts` "every arrival order and duplicate gives one state" (properties reused from `convergentPolicyModel.test.ts`) | 15 | built |
| 4 | Quorum claim in `machine-core`: grant, persisted grant before send, proof-carrying claim, epoch, lease, tie-break, fencing, derived status | `taskClaim.test.ts` "two claimants of the same epoch with disjoint voters: both admissible, the lowest (at, wid) wins in every order"; then "a claim with fewer than K distinct grants is refused" | 22 | built (fake signatures, injected verifier) |
| 5 | Rights: topic right in the manifest (`register-rights`), `not-allowed` naming the allow command, `K` in signed network settings | `messageRights.test.ts` "an origin without the task right is refused and the error names the command to allow it" | 8 | built, NOT wired: `message-rights` manifest (`machine-core/messageRights.ts`, `machine admin message-rights --list/allow/remove/k`), stored on the signing machine only; no document kind, no distribution, daemon does not read it (step 6). Named `message-rights`, not `register-rights` |
| 6 | Wire: sync, `claim-request`, `grant` frames on the peer channel; push on write; outbox on contact; two in-process daemons | `twoDaemons.test.ts` "a write made while B is offline reaches B on its first contact" | 15 | PARTIAL (MACH-253): only the direct `app-message` / `app-message-ack` frames are wired (receiver in `peerService.ts`, `appMessageDeps.ts`, `appMessageHandlers.ts`, `task` stub to `app-inbox.json`; sender `appMessageSend.ts`; test `appMessageE2e.test.ts`). In-doubt is not acked (P-4 b). Not built: sync, `claim-request`, `grant`, push on write, quorum, carriers/outbox on contact, wake, CLI verbs. Rights are read from `message-rights.json` on the receiver, which has no distribution yet (installed by hand) |
| 7 | CLI surface for wrappers (JSON): `machine state put/get/watch`, `machine claim`, `machine send`, status text | `claimCli.test.ts` "no quorum prints `1 of 2 reachable`, the asleep machine and the wake command, exit non-zero" | 10 | PARTIAL (MACH-253): `machine send <peer> <topic>`, `machine outbox [flush]`, `machine inbox [ack]` done (direct, one machine, no quorum, `--wake` off by default, `--json` stable fields, `appMessageCli.test.ts`); exit 0 acked or QUEUED (machine off/unreachable/no answer: kept in the outbox, `status:"queued"`, a [warn] when no daemon runs), exit 1 FAILED (not allowed, refused...; was: exit 1 for waiting), the daemon flushes the outbox by itself on start, wake, network change, a connecting peer and the retry schedule (`outboxFlusher.ts`, optional `wakeForDelivery` not wired yet); an ack of another message is bad-ack (MACH-270); `state`, `claim`, status text not started |
| 8 | Real run, with the task-owner wrapper over steps 1 to 7 (outside machine) | acceptance script, not a unit test | 12 | not started |
| 5b | TODO: per-origin quota on the dedupe store and the outbox (an allowed origin must not fill the 4096 cap) | `appMessageDedupe.test.ts` "one origin cannot take more than its share of the store" | - | not started |
| 7b | TODO: `machine status` shows claims refused as `not-allowed` locally (differing allow sets, 6.3) and `in-doubt` messages (P-4) | `statusCli.test.ts` "a claim refused here is listed with the allow command" | - | not started |

Steps 1 to 4 tests: `appMessage.test.ts`, `appMessageDedupe.test.ts`, `appMessageOutbox.test.ts` (machine-core and machine-cli), `replicatedStore.test.ts`, `taskClaim.test.ts` (seeded property test, 40 seeds). Not wired: no real signatures on the wire, no persistence of voter state.

**Real run yoga6 + mac-m2 becomes possible after step 7** on the machine side, provided the task wrapper calls the step 7 verbs (task-owner, not part of these percentages beyond step 8), P-1 is answered with `K` = 2, and the flow side exists (links 8 to 9 of section 5, outside machine). What the run would load, in plain words: both daemons with the peer link and the new frames on, the rights set for the `task` topic approved on both, `K` = 2, a task created on yoga6, mac-m2 woken or already awake, taking the task (yoga6 confirms), running the flow stub in its sandbox, renewing its lease, writing the result back; then mac-m2 killed mid-run to see the lease lapse and the task become claimable again at epoch 2, and mac-m2 started while yoga6 is asleep to see it refuse with `no-quorum` and say why. Steps 1 to 4 can run without a second machine (in-process); 6 is the first with two real daemons.

## 10. Threat model check (threat-model.md, hard rules)

- Rule 3: a message only invokes a handler registered in the admin-signed manifest. A task spec is peer-controlled input: it names a flow, never carries a script, path or command (phase 2 gate, flow row: peer-controlled `flowRef`, `--cwd`, `--inputs`); the worker maps the name to its OWN flow catalog. To be re-checked by the flow owner before step 8.
- Rule 4: replicating state grants no right. A message never changes the manifest, `K` or the voting group; those are admin-signed. New threat rows to allocate: forged or replayed grant (signed over the exact tuple and lease; replay of a lapsed grant is refused by expiry), double claim in a split network (bounded, P-1), stale-result overwrite (fenced), task content flooding (caps: 16 KiB per key, key count, per-origin write rate), task content visible on every machine (P-2).
- Rule 8: audit has ids, topic, size, outcome, never spec or result content.
- Rule 11: through the relay or a carrier every message is sealed per addressee; state sync runs on the encrypted peer channel. Rule 1: no new listener, new frames on the peer one.
- P-1, P-4, P-5, P-6: handful of machines; only the human widens rights or sets `K`; no master (any machine creates and claims).

## 11. Not verified

- Flow repo and its plans: not found on this disk; link 8 beyond sbx is from the factory plan only.
- `task claim` and the `remote` strategy over a real peer: live check still to do (task docs). `queue wait` on mac-m2: refused in the first real run, not re-run.
- Whether a child process sees `MACHINE_CALLER_ID` in practice (queue-owner flagged it [U]).
- Wake timing on real hardware (decision 62, 97); "about 8 s" is a report.
- The real-network benchmark (QUEUE-17) has not run.
- The quorum design (6.3) is checked only by a seeded property test (40 seeds) of the pure code, not model-checked; voter state is not persisted yet and nothing runs over a wire.
- Whether the machine identity key is available to sign from the daemon without a passphrase, and whether registrations of all machines are present on every machine (S-1 pairing gap, `replication-algorithm.md` F1, F7): not checked in code.
- The 120 s skew and 30 days window caps for whole policies are themselves not verified in code (`convergent-policy-model.md` section 12).
- Nothing in this file was run; no peer was contacted.
