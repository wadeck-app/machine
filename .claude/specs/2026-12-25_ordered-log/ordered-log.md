# Ordered log of alias commands

**Status:** DRAFT v5 2026-12-25 (MACH-171), after two blind reviews and decisions D-LOG-7 (deferrals in section 15), D-LOG-10 (quorum of the reachable set) and D-LOG-11 (no fork handling). Marks: [V] verified in code or spec at the cited place; UNVERIFIED = not checked; INVENTED = a name or rule proposed here, not in the repo. Nothing was run. Context: `distributed-mode.md` (sections 6 to 9, "Decided 2026-12-25"), `threat-model.md` section 8, `guiding-principles.md`. This file is the only place that uses ordering vocabulary (slot, index, ballot, quorum); tools see neutral words (`wrapper-contract.md`). Lease, claim and heartbeat are tool logic, not here.

## 1. Goal and scope

`machine distribute` replicates alias COMMANDS (example `@task new xxx`) and guarantees the same order on every machine (user, D-2). A machine that was off applies the commands it missed, in order, when it wakes. Quorum = strictly more than half of the machines REACHABLE when the proposer proposes (section 5, 7; user, D-LOG-10, which replaces "majority of all enrolled", D-P1b in `decisions.md` [V], and the withdrawn D-LOG-9 view).

Scope principle (user, via the coordinator): ADMIN actions (policy, aliases, enrol, revoke, message-rights, settings) need no consensus: signed, distributed, applied as today. Only MACHINE-origin actions go through this log. Admin actions never enter the log.

Architecture (user, binding): tools build their state on this log so it is the SAME replicated memory on every node; a command is applied only after its slot is decided, then on EVERY node in log order, once per node, by a handler the tool registers locally (hard rule 3). No unordered send-to-all exists; direct `send` is only a transport inside `machine` and for 1-1 admin needs. Tool-facing view: `wrapper-contract.md`.

User-decided: same order everywhere; majority quorum; replay of missed commands. NOT user-decided (mine, reversible): the per-slot protocol, entry fields, settings names. `distribute.ts` (`distributeMachine:294`, `distributePolicy:471` [V]) is today the ADMIN document distribution: verb name O-9.

## 2. What the user must know

| Fact | Detail |
|---|---|
| Availability over fixed membership | ANY awake group commits, down to one machine. Accepted by the user (D-LOG-11): if disjoint groups ever commit with no overlap, two decided histories exist; detected on contact as an error, no handling (section 7) |
| Wake | D-K5b: rate-limited and audited. BUILT: `wakeRatePerHour`, default 6 (`wakeForDelivery.test.ts:69`, `daemonEntry.ts:512` [V]); it stays |
| Origin | The origin must be awake once to sign a command and hand it to ONE other machine; after that any machine can propose it (section 4) |
| Differing admin documents | With laptops often asleep, machines holding different admin documents is the normal state; it never splits the voting set (section 7) but delays commands that need a missing document |
| Enrol and revoke | Admin documents, rights change at once; they never wait for the log and the log has no membership entries (section 7) |
| First usable version (built) | `machine send <peer> <topic>`: one awake machine, acked, never twice, kept in the sender's outbox when the peer is off (`cliAppMessage.ts:176` `runSend` [V]); sent later by `machine outbox flush` (`cliAppMessage.ts:111-114,240` [V]); automatic flush is not built (commit a65d542: "flush schedule" NOT done; "block A" UNVERIFIED). It gives NO order, NO replication, NO quorum |

## 3. Guarantees and non-guarantees

| Guarantee | Holds when |
|---|---|
| One value per slot: no two machines decide different values at index i | WITHIN one reachable set R: more than half of R persisted (with fsync) before replying, no voter lost its state, no enrolled machine compromised (crash-fault model, section 15). ACROSS disjoint reachable sets it does NOT hold (section 7) |
| Same order everywhere | every machine applies 1, 2, 3 ... without a hole |
| A command is applied once per machine | dedupe at apply on `proposalId` |
| Off machines catch up | a returning machine votes only after catch-up (section 6); some awake machine must still hold the entries |

| Not guaranteed | Said where |
|---|---|
| Same RESULT everywhere | section 8 |
| One history when disjoint groups both commit (two decided values at one index) | section 7: detected on contact as an error, no handling |
| Progress under an adversarial scheduler | section 5 |
| Safety after a voter loses its disk or restores a backup, or with a compromised enrolled machine | section 15 (deferred, risk documented) |
| Atomic multi-entry units | O-6 |

## 4. Command and slot binding (separate)

Signed COMMAND (slot-free, carrier-friendly): `{ proposalId, origin, targets, topic, alias, args, schema, notAfter, sig }`.

| Field | Content |
|---|---|
| `proposalId` | `<originUuid>:<random 128 bit>`, once per command (shape of `newAppMessageId`, `appMessage.ts:53` [V]) |
| `targets` | `all` or machine UUIDs (CLI takes names), handed to the handler as information: EVERY node applies every decided command to its replicated state; effects outside it are the tool's per-node choice, machine fires none (D-LOG-5) |
| `topic` | matches `TOPIC_PATTERN` (`appMessage.ts:23` [V]) |
| `alias`, `args` | alias NAME only (`command-aliases.md` section 4); args typed, alias values resolved by the origin, whitelist checked at the executor |
| `schema`, `notAfter` | schema version; expiry at most `APP_MESSAGE_MAX_LIFETIME_SECONDS` (`appMessage.ts:21` [V]) |
| `sig` | BUILT (MACH-280, `commandSignature.ts`): origin identity key over every other field of the command, domain `machine/ordered-log-command/v1`; checked by every voter at first accept; relayed and adopted commands keep it. Built fields today: `proposalId`, `origin`, `topic`, `args`; `at` is the proposer's, outside the command |

**Command signature: no expiry, restore, mixed versions (MACH-318).** The signature carries no `at` or expiry: a signed command that was never decided stays decidable while its origin is registered; the bound is the registration (a revoked, expired or re-registered origin is refused by every voter, tested over the real `resolveKey` of `logWiring.ts`). Chosen because the smallest alternative (an expiry in the signed body) would be re-checked by no adopter (section 5, item 3) and a clock check at first accept already exists for `at`. A decided slot is never pruned: the duplicate check (`findProposal`) relies on it. At daemon start a queued own command whose signature is missing or no longer verifies ends `failed` (cause from the check, fix: resubmit with `machine distribute`); it is not re-signed. A proposer that cannot reach a peer because that peer refuses the message (older build) puts the peer's own error and "run `machine cli update` on <peer>" in the reason of the pending command.

SLOT BINDING: any machine that holds a pending command may propose it: slot value `{ index, prev, at, command }`; `at` (D-LOG-5) is set by the PROPOSER, not signed by the origin, and checked at first accept: `|at - voter clock| <= log.skewBoundSeconds` (setting, default proposed 120 s, `distributed-mode.md:161` [V]) and `at >=` the `at` of the previous decided slot. Appliers see `at` as proposer time bounded by every accepting voter and monotone in log order, NOT a certified clock; a lease may rely on it only with that tolerance. Appliers use no clock, no random, no file read. `prev` = hash of the decided slot value at index-1; slot 1 uses the hash of the genesis anchor (section 7), which contains the network id. The decision certificate proves the binding. The origin is only needed to sign and hand the command to one other machine (carriers, kind `app-message`, `wrapper-contract.md` section 8).
Network id: not found in the code (grep `networkId` in `machine-core/src`: no match). Candidate: the `adminKeyId` carried by every registration (`registration.ts:54` [V]); UNVERIFIED that it identifies one network and survives an admin key change. Size: command at most `log.maxCommandBytes` (default 136 KiB of JSON, MACH-335, threat T-172); larger by reference UNDESIGNED (O-5).

Decision certificate of slot i: the PROPOSAL (ballot, with the signed reached set R, section 5) plus signatures of more than half of R over `(i, ballot, R, hash(slot value))`. A verifier checks that every signer is in R and enrolled and not revoked in its admin documents (how "at that time" is established is UNVERIFIED: revocation entries carry no date, `revocation.ts:12` [V]) and that the count exceeds half of R. About N x (UUID + signature); signature size UNVERIFIED; at N=5 and 64-byte signatures about 0.5 KiB.

## 5. Commit protocol: single-decree Paxos per slot

Ballot = `(counter, proposerId)`, compared lexicographically. Every machine is a voter AND may propose.

**Persisted state, always written BEFORE the message that depends on it is sent:**

| Who | State | Before |
|---|---|---|
| Proposer | ballot counter, incremented and persisted | using the ballot in a prepare; a ballot is NEVER reused |
| Proposer | its own promise for that ballot | sending the prepare |
| Proposer | the chosen value (adopted or own) and its own accept | sending the accept |
| Voter | `promised` (highest ballot) and `accepted` (ballot, value) per slot | each promise or accepted |
All persisted writes are fsynced (amnesia detection is deferred, section 15). Promises are PLAIN (crash-fault model, D-LOG-7); only `accepted` is signed and the certificate is made of those signatures.

| Step | Rule |
|---|---|
| 0. Precondition | A voter votes at slot i only if it holds the DECIDED slot value i-1 (its `prev`). Slot i+1 needs i decided, never applied |
| 1. Probe, prepare | Proposer probes liveness (`log.probeTimeoutMs`), fixes the reached set R (itself included) and signs it into the ballot; sends `prepare(i, b, R)` to R. Safety is that of Paxos within R (section 7) |
| 2. Promise | Voter with `b` above `promised`: persists, replies `promise(b, accepted)`; else `nack(promised)` |
| 3. Adopt | With promises from more than half of R (own included): if any reports an accepted value, MUST propose the value of the highest accepted ballot; else its own pending command |
| 4. Accept | `accept(i, b, v, adopted)`; `adopted` says whether `v` is the highest reported value, trusted as sent. Voter with `b >= promised`: persists, replies signed `accepted(i, b, hash v)` |
| 5. Decide | More than half of R in signed `accepted` for the same `(b, v)` = decided; proposer sends `decide(i, certificate, v)`; any machine answers a prepare or accept for a decided slot with the certificate |
| 6. Wait | The proposer waits for ALL machines of R to answer, up to `log.reachWaitMs`, before deciding on a bare majority of R; it wakes nothing for quorum. A machine that has not caught up since it started, with nobody reachable, does not propose or vote: the command stays pending (never failed); after `log.quorumWarnAfter` the status escalates, still pending. A voter not caught up yet refuses the round at once and fetches in the background |

**Validation of adopted values (item 3, decided).** Validate only at the FIRST accept, known from the proposer's `adopted` flag (trusted; a compromised enrolled machine can lie, T-xxx-b). If `adopted` is false the value is fresh and the voter fully validates it (section 8). If true the value is ADOPTED: the voter checks only integrity (command signature, `prev`, index, that it equals the highest reported value) and is exempt from freshness and rights checks, because the first acceptor validated it. Alternative rejected: deciding a no-op instead would break adoption (a decided value must be the highest accepted one) and could fork a slot already decided. Cost: an adopted value can be decided after `notAfter` or after its origin lost a right; `notAfter` and rights are therefore NEVER re-checked at apply (a machine replaying days later must apply what was decided); only apply-time local outcomes of section 8 apply.

**Orphan slot.** A voter that accepted at i but lacks the decision cannot vote at i+1. It is handled by the catch-up fetch of section 6 (same `decided?`/`decide` frames): ask, learn, or re-run slot i with a higher ballot (adoption keeps the accepted value), then proceed to i+1.

**Equivocation.** Two signed `accepted(i, b, ...)` by the same key with the same slot and ballot but different values prove only that the holder lost or ignored its persisted state, not intent (an honest machine restored from a backup produces them). Detection and the stop-and-re-enrol step are deferred (section 15); the proof, if seen, is shown in `machine status`.

**Liveness (honest).** Two proposers can raise ballots forever. Mitigation: randomized backoff only (`log.backoffMinMs`/`log.backoffMaxMs`); no proposer hint (deferred), no standing leader. Progress is probable under a fair random scheduler, not guaranteed under an adversarial one.

Availability: any reachable set R commits with more than half of R, down to one machine alone (one disk). Quorum depends on who answered the probe, not on the enrolled count.

## 6. Apply, replay, compaction

| Item | Rule |
|---|---|
| Cursors | `decided` and `applied`; deciding never waits for apply |
| Apply record | Per machine, persisted, keyed by `proposalId`: `{index, state, cause, fix}`; states `started`, `done`, `failed`, `skipped:<reason>`, `duplicate` |
| Duplicate | A `proposalId` with a record is not run again: `duplicate` (a command decided at two slots; voters also refuse an already-decided `proposalId` at accept) |
| Start record | `started` is persisted BEFORE the tool runs the command (shape of `beginConsume`, `appMessageDedupe.ts:42`, `finishConsume:51` [V]) |
| Resume token | The tool stores an opaque token (from `position()`; INVENTED content: index and hash of the last applied slot value) in the SAME atomic write as the effect; on restart `machine` calls the handler only for slots after it (`wrapper-contract.md` section 3). The machine's own `started`/`done` record stays the dedupe net |
| Crash after `started` | No in-doubt state exists (D-LOG-7): a tool must write state and token atomically (the command is applied or called again once) OR dedupe on the SAME `proposalId`; a handler registration declaring neither is REFUSED at registration, with the fix. The `machine log in-doubt/resolve` CLI is deferred (section 15) |
| Ack | Per machine, signed: applied up to index j (internal) |
| Catch-up | Fetch from the first missing index in pages (`log.fetchPageBytes`, frame at most 64 KiB + 512 B, `carriers.md` 9.1 [V]); verify prefix chain, command signature, certificate against its signed R (section 7). A returning machine votes only after catch-up. Two decided entries with the same index and different hash seen on contact are an error shown in `machine status`, no further handling (section 7). Frames: `decided?(i)` answered by `decide(i, certificate, v)`; a machine that is behind answers `behind(last decided index)`. An orphan slot (accepted, decision unknown) uses the same frames before voting at i+1 |
| Storage | Warn when entries held for a non-acking machine exceed `log.storageWarnBytes` or `log.storageWarnEntries`, naming the machine and the fix (bring it online or revoke it) |
| Compaction | None: the full log is kept (deferred, section 15). The storage warning above is the only guard |

## 7. Reachable set, admin documents, genesis (D-LOG-10, D-LOG-11)

**Reachable set R (user, D-LOG-10; replaces "majority of all enrolled", D-P1b, and the withdrawn D-LOG-9 view).** Per slot the proposer probes liveness (`log.probeTimeoutMs`) and fixes R = itself plus the machines that answered. R is signed inside the proposal (the ballot). The slot is decided when more than half of R sign `accepted`; the certificate is the proposal with R plus those signatures (section 4). Sleepers are neither counted nor woken for quorum. `log-decide` is sent to R first, then, best effort, to every other peer not left aside (one awake but too slow for the probe applies it at once; MACH-349), never waking a machine and never queued in the outbox: a machine that misses it catches up with `log-fetch` on start and on contact. A machine not caught up since it started, with nobody reachable, does not vote (section 5, step 6). There are no membership entries: enrol and revoke stay immediate admin documents.

**Accepted by the user (D-LOG-11): if disjoint groups ever commit with no overlap, two decided histories exist; detected on contact as an error (prev-hash chain, certificates), no handling.**

**Admin documents (no consensus).** Enrol, revoke, rights, aliases, settings are admin documents: signed, distributed by carriers or direct delivery, applied as today (hard rule 4). Their effect on RIGHTS is immediate and unilateral: a revoked key is refused at once locally, a voter holding a revocation refuses that origin's pending commands and that voter's votes.

**Effective directory digest** (display and out-of-sync detection only, not quorum): hash over the sorted `(uuid, identityPublicKey, revocation floor)` of each registered machine, from `registration.ts:14,21,54` and `revocation.ts:11,12,22` [V] (`validTo` and any clock-dependent field are EXCLUDED so skew cannot change it). A refusal caused by a missing admin document is `directories-differ(own digest)` and CARRIES the signed admin documents the peer lacks (self-authenticating: the admin signature), so convergence takes one round trip, within the 64 KiB frame, paged.

**Genesis and replay.** Only the genesis anchor exists: a `log-anchor` admin document (INVENTED) `{networkId}` signed by the admin key; `prev` of slot 1 = its hash. Replay verifies the prev-hash chain and every certificate from slot 1 (signers in the signed R, count above half of R). A replayer counts only signers it does NOT hold as revoked; a certificate left without a majority is refused; a command whose origin it holds as revoked is REFUSED (`skipped:origin revoked`), never "applied and flagged". Cost: a later replay can skip legitimate older commands of a now-revoked origin, so machines may differ (O-3); revocation entries carry only `{uuid, serial}` (`revocation.ts:12` [V]), no log floor. Anchors beyond genesis are deferred (section 15).

## 8. Validation and outcomes

| Class | Examples | Rule |
|---|---|---|
| Deterministic, at FIRST accept only (section 5) | schema; command signature; `at` within `log.skewBoundSeconds` of the voter clock and not below the previous slot's `at`; the applier assigns numbers from state and derives ids from `proposalId`, a duplicate id is `skipped(duplicate id)`; origin enrolled and not revoked in the voter's admin documents; origin's right for the alias (message-rights row); alias NAME known; size; `notAfter` not passed; `proposalId` not decided | failure: no accept; never commits |
| Apply-time, per machine | local command failure; local allow refusal (the executor also runs its own allow check); alias unknown here; origin revoked (section 7) | recorded per machine with cause and fix: `failed`, `skipped:<reason>`; never silent. NEVER `notAfter` |
| Missing admin document | voter lacks manifest, alias table or settings document | refuses `rights-differ` or `alias-unknown-here` naming the document, attaching it when it can; the command stays pending: liveness only, never safety |

Dependency (block D): the message-rights manifest and the alias table are admin documents; the manifest is NOT distributed yet (`distributed-mode.md` step 5 [V]). Until block D, `distribute` is not shippable (O-7). "Same order" is not "same result".

Waiting vs expiry: a pending command is never failed by waiting. At `notAfter` the ORIGIN reports `skipped(reason: expired)` to the sender explicitly (outbox status, `machine status`); there is no silent drop.

Mapping to tool-visible states (`wrapper-contract.md`): not enough machines reachable, or a missing admin document: `pending(reason, machines)`; applied: `done`; `skipped:<reason>`; `failed(cause, fix)`.

## 9. Settings (no hardcoded constants)

Agreement-affecting settings are identical on every voter: an admin-signed network-settings document (INVENTED; `distributed-mode.md:153` mentions admin-signed network settings [V]). Local ones live in the machine config. Defaults marked proposed are guesses to measure.

| Setting (INVENTED names) | Default | Where |
|---|---|---|
| `log.maxCommandBytes` | 136 KiB, at most 224 KiB (log message payload cap 256 KiB, `appMessage.ts`) | machine |
| `log.quorumWarnAfter` | proposed 10 min | local |
| `log.probeTimeoutMs` | proposed 2000 | local |
| `log.reachWaitMs` | proposed 3000 | local |
| `log.backoffMinMs`, `log.backoffMaxMs` | proposed 200, 5000 | local |
| `log.quotaPerOriginPerMinute` | 120 (cf. `MAX_APP_MESSAGES_PER_MINUTE`, `appMessageWire.ts:60` [V]) | network |
| `log.fetchPageBytes` | one frame | local |
| `log.storageWarnBytes`, `log.storageWarnEntries` | proposed 64 MiB, 10000 | local |
| `wakeRatePerHour` | 6, BUILT (`wakeForDelivery.test.ts:69` [V]); unchanged | local |
| `log.dedupeKeepDays` | follows `notAfter`, at most 30 | network |
| `log.skewBoundSeconds` | proposed 120 (`distributed-mode.md:161` [V]) | network |

## 10. Rights and security

Rights: the 8 log topics (the 7 of the log and `log-outcome`, D-LOG-OUTCOME-IMPLIED) are implied by enrolment (D-LOG-13: `impliedByEnrolment`, `messageRights.ts`), no manifest entry; the executor runs its own allow check, which is what protects a command; a revoked machine loses log access at once (hard rules 3, 4).

D-LOG-14 `allow-sync` (pre-check of `machine distribute`, `tool-applier-contract.md` section 5): the view each machine sends a peer is gzip-packed on the wire (`packAllowView`, `allowCache.ts`) because a 190-entry list is 19.7 KB as text, over the 16 KiB app message, and about 2 KiB packed; the receiver unpacks with a size cap. `leftAside` in `log-settings.json` (list of machine names, default none, `logSettings.ts`) leaves a machine out of probe, quorum and pre-check; it still fetches and applies on contact.

Threat rows, PLANNED (next free ids after T-179 proposed in `carriers.md`; `threat-model.md` highest is T-171, grep; do not edit it; hard rule 10: none `Open` at ship):

| Planned id | Threat | Mitigation |
|---|---|---|
| T-xxx-a | Voter state loss or equivocation: same ballot, two values | fsync before replying; detection deferred (section 15); RISK documented |
| T-xxx-b | A COMPROMISED enrolled machine (lies in `adopted`, forges a plain promise, equivocates) breaks safety until it is revoked | crash-fault model (D-LOG-7): enrolled machines are trusted; only `accepted` is signed; revoke at once (admin document); a stronger model is deferred |
| T-xxx-c | Proposer forks the log | majority intersection, adoption, `prev` chain |
| T-xxx-d | Command replayed at another slot | `proposalId` dedupe at voters and at apply |
| T-xxx-e | Revoked origin or voter | immediate local refusal; replay refuses (section 7) |
| T-xxx-f | Forged or inflated R (a proposer lists machines that did not answer) | verifier checks signers are in R, enrolled, not revoked, and that more than half of R signed; a listed machine that did not sign counts against the proposer |
| T-xxx-o | Two decided histories from disjoint reachable sets | ACCEPTED by the user (D-LOG-11); detected on contact as an error, no handling |
| T-xxx-g | Flooding by an allowed origin | `log.quotaPerOriginPerMinute`, entry cap |
| T-xxx-h | Alias args inject a command | alias NAME only; whitelist at the executor |
| T-xxx-i | Wake abuse from the outbox | D-K5b, `log.wakeRatePerHour`, audit |
| T-xxx-j | Forged genesis anchor | admin-signed; no other anchor exists |
| T-xxx-k | Every command visible on every machine | P-2 decided; sealed per addressee on carrier paths (rule 11) |
| T-xxx-l | Ballot duel as denial of service | per-origin prepare rate cap; backoff |
| T-xxx-m | A restored machine votes with old state | not mitigated now; section 15 |

Hard rules: 3, 4, 8 (audit: index, topic, alias name, origin, proposalId, outcome; never args), 11, 1 (new frames on the existing peer channel).

## 11. Reused vs replaced from built work

| Built piece | File | Verdict | Note |
|---|---|---|---|
| Envelope, domains, caps, id shape | `machine-core/src/appMessage.ts` (`:14,17,21,23,53`) | generalise | Command is a new signed body; sign/verify and seal helpers reused |
| Dedupe | `appMessageDedupe.ts` (`beginConsume:42`, cap `:10`) | reuse the begin/finish shape | Key `proposalId`; cap becomes a setting tied to `notAfter` |
| Outbox | `appMessageOutbox.ts` (`enqueueOutbox:37`, cap `:9`) | generalise | Holds undecided commands; done = decided |
| Signer | `signAppMessageAck` (`appMessage.ts:201`) | reuse | `accepted` and applied-up-to (promises are plain) |
| Frames | `appMessageWire.ts` | generalise | New: prepare, promise, accept, accepted, decide, decided?, fetch, behind; sizes UNVERIFIED |
| Rights manifest | `messageRights.ts` (`rightFor:143`, `quorumK:161`) | reuse `rightFor`; replace `quorumK` and `k` | more than half of the reachable set (D-LOG-10, replaces D-P1b) |
| Grant code | `taskClaim.ts` (`decideGrant:90`, `collectQuorum:162`, `VoterState:67-71`, `granted` keyed `<task>#<epoch>`) | generalise | Grant-once becomes promise/accept `{promised, accepted}` per slot, persisted before send; epoch, lease, task rules leave this layer |
| Replicated store | `replicatedStore.ts` (`admitTaskWrite:88`, `planSync:141`) | keep for non-ordered keys | Claims and commands leave it |
| Claim keys | `parseTaskKey`, `buildClaimWrite` (`taskClaim.ts:209`), `admitClaim:242` | replace | The claim is a tool alias command ordered by the log (O-2) |
| Carriers | `carry.ts` (`checkCarriedDocument:93`, `CARRY_NOT_CARRIED_KINDS:80`) | new kind `app-message`, origin-key check: piece 1 only | Carries commands before decision; beyond piece 1 deferred (section 15; which part is "piece 1" is the coordinator's plan, UNVERIFIED here). Not log catch-up (`fetch`). Relay inbox out of scope. A carrier is an online third machine |
| Direct send | `cliAppMessage.ts` (`runSend:176`), `appMessageSend.ts` (`sendAppMessage:44`) | keep | Transport inside `machine` (commands before acceptance) and 1-1 admin needs; never replication; no unordered send-to-all |

## 12. Open points

| # | Point | State |
|---|---|---|
| O-1 | Dueling proposers: probabilistic liveness; backoff values to measure | UNVERIFIED, S3 |
| O-2 | Remove the claim key family from built code; the task wrapper's claim and lease spec | task-owner |
| O-3 | Anchors at revocation; revocation floor in the log; registration expiry by time; that a machine keeps every registration and revocation it held | UNVERIFIED |
| O-4 | Snapshot content, bootstrap of a new machine, whether revoked registrations are kept | UNDESIGNED |
| O-5 | Commands and attachments over `log.maxCommandBytes`: by reference (id and hash in the command, bytes outside the log). Out of scope of this spec | Files of actor messages: built, `../2026-11-13_machine-network/attachments.md` (MACH-347). A large command text: UNDESIGNED |
| O-6 | Multi-entry atomicity: other commands can interleave between i and i+1 | open |
| O-7 | Distribution of the manifest and alias table as admin documents (block D) | open, blocks shipping |
| O-8 | Real values of the settings | open |
| O-9 | Verb name: `machine distribute` vs `machine admin resend` | open |
| O-11 | How a verifier establishes "enrolled and not revoked at that time" for a signer in R; values of `log.probeTimeoutMs`, `log.reachWaitMs` | UNVERIFIED |
| O-10 | Network id source (`adminKeyId`?) and behaviour across an admin key change | UNVERIFIED |

## 13. Contradictions with existing specs (not edited)

| Spec | Statement | Conflict |
|---|---|---|
| `distributed-mode.md` 6.2, 6.3 | Claim key family, fold winner, epoch grant, lease in machine | replaced; lease moves to the task wrapper |
| `distributed-mode.md:155` | Failed claim blocks the task up to 12 min | no grant outlives its slot; 12 min was a lease expiry, now task-level |
| `distributed-mode.md` 6.1 | Dedupe cap 4096 on message ids | dedupe by `proposalId` |
| `distributed-mode.md` K5 and wake text | Wake OFF by default | superseded by D-K5b |
| `decisions.md` D-P1 | `k` in the manifest | superseded by D-P1b; code `quorumK` (`messageRights.ts:161`) still follows D-P1 |
| `command-aliases.md` section 2 | Aliases are per-target policy bodies | "alias known" needs O-7 |
| `distributed-mode.md` "Decided 2026-12-25" | "the grant carries the directory version it counted" | replaced: quorum is more than half of the signed reached set R; its "4 enrolled need 3 awake" row (D-P1b) is superseded by D-LOG-10 |
| user principle (admin needs no consensus) | admin actions signed, distributed, applied | no conflict: admin documents never enter the log |
| `C:/Workspace_Tooling/_coordinator/.claude/docs/work-cluster-goal.md:9` [V] | "switching transport is a configuration choice" (same line: transports are not equivalent) | false for uniqueness and shared sequence: `wrapper-contract.md` section 8 |

## 14. Simulation acceptance S3

Pure, seeded, `machine-core`, no I/O; each a test written first. Order is the priority order.

| # | Scenario | Pass when |
|---|---|---|
| k | Adopted-then-invalid value (expired `notAfter`, origin since revoked, right removed) | the slot still decides the adopted value; apply records per-machine `skipped:<reason>` except `notAfter` never checked |
| l | Orphan slot: a voter accepted at i, never learned the decision | it asks, learns or re-runs slot i, then votes at i+1; no stall |
| m | Digest divergence stall: machines hold different admin documents | refusals carry the documents; one round trip converges; the voting set is never affected |
| n | Reachable majority commits with sleepers asleep (R of 2 among 4 enrolled; R of 3 among 5) | commits; sleepers are not woken; certificate carries R; on wake they catch up before voting |
| a | Random proposals from every origin and proposer, delay, drop, duplicate, N=2..5 | same sequence everywhere; no two values at one index |
| b | 2/2 then 3/1 partition, then heal (each side probes only its own side) | each side commits only on its own R; after the heal the sides are detected as an error if they disagree (no handling); the 1 catches up in order |
| c | Machine off for days | catch-up in pages, certificates verified; the full log is kept |
| d | Duplicate delivery, lost ack, command decided at two slots, crash between record and apply | applied once; the second is `duplicate`; after the crash the tool's token decides (atomic tool) or its `proposalId` dedupe; a handler declaring neither is refused at registration |
| f | Clock skew on one machine, including one beyond `log.skewBoundSeconds` | order unchanged; that machine's accepts refuse the `at`; `at` stays monotone in log order; `notAfter` only at first accept |
| g | Deterministic-invalid command; non-deterministic failure on one machine | the first never commits; the second recorded per machine |
| i | Revoked origin | pending commands refused at once; entries signed by it refused at replay |
| j | Adoption, including 1/1 (N=2) and 1/1/1 (N=3) splits, N=2..5 | a value accepted by one voter at a lower ballot is adopted by a later proposer; a fair scheduler decides within bounded ballots; duelling without backoff shows the livelock |

Real runs, not only simulation (D-LOG-7): sleep and wake of a machine, 2/2 and 3/1 partition, catch-up of a machine that was off.

## 15. Deferred (D-LOG-7, not built; the reason is the crash-fault model and home scale)

| Deferred | Reason and what stands in for it |
|---|---|
| Signed promises and the justification of `adopted` | Enrolled machines are trusted (crash-fault model); only `accepted` is signed. A compromised enrolled machine breaks safety until revoked (T-xxx-b) |
| Proposer hint | Randomized backoff only; liveness probabilistic |
| Voter amnesia detection (`stateCounter`, peer comparison, stop and re-enrol) | Voter state is persisted with fsync; a restored backup or lost disk is a documented risk (T-xxx-a, T-xxx-m) |
| Compaction and snapshots | Full log kept; the storage warning is the only guard |
| Anchors beyond genesis | Genesis only; replay verifies from slot 1 |
| `machine log in-doubt` and `resolve` CLI | No in-doubt state: a tool writes state and token atomically or dedupes by `proposalId`, else its handler registration is refused |
| Carriers beyond piece 1 | Piece 1 = core `CarryStore` holding an `app-message` for an offline addressee (`packages/machine-core/src/carry.ts`, `carryAppMessage.ts` [V exists], commit 95e84bd [V exists]); no wire, no daemon. The rest is deferred |

Removed by user decision (D-LOG-11): high-water gossip, known-gap refusal, fork freeze, admin `fork-resolve`, fork scenarios. Stays in scope: the wake rate limit already built (delivery only, never to reach quorum).
