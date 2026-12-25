# Ordered log of alias commands

**Status:** DRAFT v3 2026-12-25 (MACH-171), after two blind reviews. Marks: [V] verified in code or spec at the cited place; UNVERIFIED = not checked; INVENTED = a name or rule proposed here, not in the repo. Nothing was run. Context: `distributed-mode.md` (sections 6 to 9, "Decided 2026-12-25"), `threat-model.md` section 8, `guiding-principles.md`. This file is the only place that uses ordering vocabulary (slot, index, ballot, quorum, marker); tools see neutral words (`wrapper-contract.md`). Lease, claim and heartbeat are tool logic, not here.

## 1. Goal and scope

`machine distribute` replicates alias COMMANDS (example `@task new xxx`) and guarantees the same order on every machine (user, D-2). A machine that was off applies the commands it missed, in order, when it wakes. Quorum = strict majority of the VOTING SET (section 7) (user, D-P1b, `decisions.md`) [V].

Scope principle (user, via the coordinator): ADMIN actions (policy, aliases, enrol, revoke, message-rights, settings, break-glass) need no consensus: signed, distributed, applied as today. Only MACHINE-origin actions go through this log. Section 7 sequences ONE effect of an admin action (who votes) and says what that costs.

User-decided: same order everywhere; majority quorum; replay of missed commands. NOT user-decided (mine, reversible): the per-slot protocol, entry fields, markers, settings names. `distribute.ts` (`distributeMachine:294`, `distributePolicy:471` [V]) is today the ADMIN document distribution: verb name O-9.

## 2. What the user must know

| Fact | Detail |
|---|---|
| 3 of 4 enrolled, only 2 awake | ZERO commits. Commands stay pending, none lost, drained when a third machine wakes |
| Wake | D-K5b says rate-limited and audited. No wake rate limit exists in code or specs (grep of `packages/machine-core/src`, `packages/machine-cli/src` and the specs found none); `log.wakeRatePerHour` proposed 6 is INVENTED |
| Origin | The origin must be awake once to sign a command and hand it to ONE other machine; after that any machine can propose it (section 4) |
| Differing admin documents | With laptops often asleep, machines holding different admin documents is the normal state; it never splits the voting set (section 7) but delays commands that need a missing document |
| Voting set change | Enrolling or revoking changes rights at once, but the voting set changes only when a majority of the OLD set is awake to activate it (section 7); otherwise `machine admin` break-glass (later task) |
| First usable version (built) | `machine send <peer> <topic>`: one awake machine, acked, never twice, kept in the sender's outbox when the peer is off (`cliAppMessage.ts:176` `runSend` [V]); sent later by `machine outbox flush` (`cliAppMessage.ts:111-114,240` [V]); automatic flush is not built (commit a65d542: "flush schedule" NOT done; "block A" UNVERIFIED). It gives NO order, NO replication, NO quorum |

## 3. Guarantees and non-guarantees

| Guarantee | Holds when |
|---|---|
| One value per slot: no two machines decide different values at index i | a majority of the voting set persists before replying and no voter lost its state (section 5) |
| Same order everywhere | every machine applies 1, 2, 3 ... without a hole (an in-doubt entry pauses THIS machine, section 6) |
| A command is applied once per machine | dedupe at apply on `proposalId` |
| Off machines catch up | a majority was awake at decision and some awake machine still holds the entries |

| Not guaranteed | Said where |
|---|---|
| Same RESULT everywhere | section 8 |
| Progress with a minority awake | sections 2, 5 |
| Progress under an adversarial scheduler | section 5 |
| Safety after a voter loses its disk or restores a backup undetected | section 5 (amnesia) |
| Atomic multi-entry units | O-6 |

## 4. Command and slot binding (separate)

Signed COMMAND (slot-free, carrier-friendly): `{ proposalId, origin, targets, topic, alias, args, schema, notAfter, sig }`.

| Field | Content |
|---|---|
| `proposalId` | `<originUuid>:<random 128 bit>`, once per command (shape of `newAppMessageId`, `appMessage.ts:53` [V]) |
| `targets` | `all` or machine UUIDs (CLI takes names): machines that EXECUTE it; every machine records it, only targets run it |
| `topic` | matches `TOPIC_PATTERN` (`appMessage.ts:23` [V]) |
| `alias`, `args` | alias NAME only (`command-aliases.md` section 4); args typed, alias values resolved by the origin, whitelist checked at the executor |
| `schema`, `notAfter` | schema version; expiry at most `APP_MESSAGE_MAX_LIFETIME_SECONDS` (`appMessage.ts:21` [V]) |
| `sig` | origin identity key, domain `machine/ordered-log-command/v1` (INVENTED) |

SLOT BINDING: any machine that holds a pending command may propose it: slot value `{ index, prev, command }`. `prev` = hash of the decided slot value at index-1; slot 1 uses the hash of the genesis anchor (section 7), which contains the network id. The decision certificate proves the binding. The origin is only needed to sign and hand the command to one other machine (via `machine send`-style delivery and carriers, kind `app-message`, `wrapper-contract.md` section 5). The proposer hint (section 5) applies to foreign commands too.

Network id: not found in the code (grep `networkId` in `machine-core/src`: no match). Candidate: the `adminKeyId` carried by every registration (`registration.ts:54` [V]); UNVERIFIED that it identifies one network and survives an admin key change. Size: command at most `log.maxEntryBytes`, default 16 KiB (`appMessage.ts:17` [V]); larger by reference UNDESIGNED (O-5).

Decision certificate of slot i: signatures of more than half of the voting set over `(i, ballot, hash(slot value))`, same ballot and value. About N x (UUID + signature); signature size UNVERIFIED; at N=5 and 64-byte signatures about 0.5 KiB.

## 5. Commit protocol: single-decree Paxos per slot

Ballot = `(counter, proposerId)`, compared lexicographically. Every machine is a voter AND may propose.

**Persisted state, always written BEFORE the message that depends on it is sent:**

| Who | State | Before |
|---|---|---|
| Proposer | ballot counter, incremented and persisted | using the ballot in a prepare; a ballot is NEVER reused |
| Proposer | its own promise for that ballot | sending the prepare |
| Proposer | the chosen value (adopted or own) and its own accept | sending the accept |
| Voter | `promised` (highest ballot) and `accepted` (ballot, value) per slot | each promise or accepted |
| Every machine | `stateCounter`: a monotone count of its persisted writes, put in each signed message | every signed message |

Promises are SIGNED (they report an accepted value, so they are evidence).

| Step | Rule |
|---|---|
| 0. Precondition | A voter votes at slot i only if it holds the DECIDED slot value i-1 (its `prev`). Slot i+1 needs i decided, never applied |
| 1. Prepare | Proposer sends `prepare(i, b)` to every reachable voter |
| 2. Promise | Voter with `b` above `promised`: persists, replies signed `promise(b, accepted)`; else `nack(promised)` |
| 3. Adopt | With promises from a majority (own included): if any reports an accepted value, MUST propose the value of the highest accepted ballot; else its own pending command (hint-chosen) |
| 4. Accept | `accept(i, b, v, justification)`, justification = the signed promises. Voter with `b >= promised`: persists, replies signed `accepted(i, b, hash v)` |
| 5. Decide | A majority of signed `accepted` for the same `(b, v)` = decided; proposer sends `decide(i, certificate, v)`; any machine answers a prepare or accept for a decided slot with the certificate |
| 6. Wait | Not enough voters reachable: the command stays pending (never failed), naming machines asleep and the number missing; the daemon wakes sleepers (D-K5b, `log.wakeRatePerHour`); after `log.quorumWarnAfter` the status escalates to a warning, still pending |

**Validation of adopted values (item 3, decided).** Validate only at the FIRST accept: the justification proves it. If no promise in it reports a value, the value is fresh and the voter fully validates it (section 8). If one does, the value is ADOPTED: the voter checks only integrity (command signature, `prev`, index, that it equals the highest reported value) and is exempt from freshness and rights checks, because the first acceptor validated it. Alternative rejected: deciding a no-op instead would break adoption (a decided value must be the highest accepted one) and could fork a slot already decided. Cost: an adopted value can be decided after `notAfter` or after its origin lost a right; `notAfter` and rights are therefore NEVER re-checked at apply (a machine replaying days later must apply what was decided); only apply-time local outcomes of section 8 apply.

**Orphan slot (item 4).** A voter that accepted at i but lacks the decision cannot vote at i+1. A proposer targeting i+1, and such a voter, first drive slot i: send `decided?(i)`; any machine holding the decision answers `decide(i, certificate, v)`; if none, run steps 1-5 for slot i with a higher ballot (adoption keeps the accepted value). Only then proceed to i+1. A machine that is `behind` answers `behind(last decided index)` and the sender replays (section 6).

**Equivocation and what is provable (items 1, 2).** Two signed `accepted(i, b, ...)` (or two signed `accept(i, b, ...)`) by the same key with the same slot and ballot but different values prove one thing: the holder lost or ignored its persisted state. They do NOT prove intent: an honest machine that restored an old backup produces them. Consequence is the same: that identity stops voting.

**Voter amnesia (disk loss, backup or VM restore, synced config), item 2.** All INVENTED:

| Part | Rule |
|---|---|
| Detection by peers | Each peer keeps, per machine, the highest `stateCounter` and highest signed ballot it saw. A message with a lower `stateCounter` than seen, or an equivocation proof, = state loss |
| Detection by the machine | At start and at every first contact a machine asks each peer for the highest signed ballot and `stateCounter` they hold from it; a higher one than its own persisted state = it lost state |
| Effect | The machine STOPS voting and proposing (refuses with `state-lost` naming the fix); peers stop counting its votes and show it in `machine status`; its signed accepts already given still count for the slots they decided |
| Admin step | The admin revokes the old registration and re-enrols the machine under a NEW identity: a re-registration with a higher serial is a new identity (`revocation.ts:11` [V]); command name INVENTED `machine admin re-enrol <machine>`. It rejoins the voting set only through a marker (section 7) |
| Residual risk | A restore with every peer asleep is undetected until first contact; safety needs that amnesiac voters were not in a deciding majority before detection: say so, no stronger claim |

**Liveness (honest).** Two proposers can raise ballots forever. Mitigations (settings): randomized backoff `log.backoffMinMs`/`log.backoffMaxMs`; proposer hint = the machine at position `i mod N` of the sorted voting set proposes slot i first; others wait `log.hintDelayMs`. No standing leader. Progress is probable under a fair random scheduler, not guaranteed under an adversarial one (S3).

| N (voting set) | Needed | Awake besides the proposer | Partition outcome |
|---|---|---|---|
| 2 | 2 | 1 | each side alone decides nothing |
| 3 | 2 | 1 | the side of 2 decides |
| 4 | 3 | 2 | 2/2: nobody; 3/1: the 3 side decides, the 1 catches up |
| 5 | 3 | 2 | the side of 3 decides |

## 6. Apply, in-doubt, replay, compaction

| Item | Rule |
|---|---|
| Cursors | `decided` and `applied`; deciding never waits for apply |
| Apply record | Per machine, persisted, keyed by `proposalId`: `{index, state, cause, fix}`; states `started`, `done`, `failed`, `skipped:<reason>`, `duplicate`, `in-doubt` |
| Duplicate | A `proposalId` with a record is not run again: `duplicate` (a command decided at two slots; voters also refuse an already-decided `proposalId` at accept) |
| Start record | `started` is persisted BEFORE the tool runs the command (shape of `beginConsume`, `appMessageDedupe.ts:42`, `finishConsume:51` [V]) |
| Crash after `started` | The idempotency probe `handled?(proposalId)` is an OPTIONAL verb of the tool contract (`wrapper-contract.md` section 1): `handled` / `not handled` / `unknown`. A tool without it, or answering `unknown`, makes every crash between start and done `in-doubt` |
| In-doubt | The log keeps deciding. THIS machine stops applying at that entry, loudly, to keep order. Plainly: every later command here, a claim included, waits behind it and the local tool state is stale until a human resolves it: a claim that arrives later is not acted on. Human CLI, not part of the tool contract (INVENTED): `machine log in-doubt` (list), `machine log resolve <proposalId> --done|--rerun|--skip`; audited, never the args (hard rule 8); not acked meanwhile (P-4 b, `distributed-mode.md` section 8 [V]) |
| Ack | Per machine, signed: applied up to index j (internal) |
| Catch-up | Fetch from the first missing index in pages (`log.fetchPageBytes`, frame at most 64 KiB + 512 B, `carriers.md` 9.1 [V]); verify prefix chain, command signature, certificate against the voting set the markers in the verified prefix define (section 7) |
| Storage | Warn when entries held for a non-acking machine exceed `log.storageWarnBytes` or `log.storageWarnEntries`, naming the machine and the fix (bring it online or revoke it) |
| Compaction | Only after every non-revoked machine acked index j AND an admin-signed anchor at j exists (section 7); a machine off forever blocks it until revoked. Snapshot format UNDESIGNED (O-4) |

## 7. Voting set, admin documents and markers

**Admin documents (no consensus).** Enrol, revoke, rights, aliases, settings are admin documents: signed, distributed by carriers or direct delivery, applied as today (hard rule 4). Their effect on RIGHTS is immediate and unilateral: a revoked key is refused at once locally, a voter holding a revocation refuses that origin's pending commands and that voter's votes.

**Effective directory digest** (display and out-of-sync detection only, not quorum): hash over the sorted `(uuid, identityPublicKey, revocation floor)` of each registered machine, from `registration.ts:14,21,54` and `revocation.ts:11,12,22` [V] (`validTo` and any clock-dependent field are EXCLUDED so skew cannot change it). A refusal caused by a missing admin document is `directories-differ(own digest)` and CARRIES the signed admin documents the peer lacks (self-authenticating: the admin signature), so convergence takes one round trip, within the 64 KiB frame, paged.

**Voting set by markers (reviewer recommendation, adopted).** The voting set of slot i is the set defined by the LAST `directory-activate` marker decided before i (genesis anchor if none). A marker is a log entry carrying the admin documents (admin signature = validity proof, verifiable from its content alone); it is decided under the OLD set; a marker changes the set by exactly ONE machine (a multi-machine change = several markers in a canonical order, sorted by `(uuid, serial)`). A voter validates a marker from its content only: admin signatures, delta of exactly one machine.

Safety, derived: every slot has exactly one voting set, fixed once the prefix i-1 is decided; no voter takes part in slot i before holding i-1 (step 0); so no slot straddles two sets.
- Previous counterexample (N=3 `{A,B,C}`, value decided by `{A,B}`, two enrolments, `{C,D,E}` a majority of 5): `D` and `E` are not voters until markers `m1 (+D)` and `m2 (+E)` are decided. `m1` needs a majority of `{A,B,C}`; a decided slot i is before `m1` in the log, so `m1` is proposed after i is decided; `{C,D,E}` cannot decide anything on their own because `D`, `E` are not voters. Holds.
- Reviewer case (A, B asleep on the old set can decide while a newer majority exists): no newer majority exists as a voting set before its markers are decided under the old set, which needs A or B awake. Holds; the price is liveness (below).
- A revoked machine stays in the voting set count until its removal marker is decided; its votes are refused locally by holders of the revocation, so only availability drops, never safety.

**Against the user principle.** Rights and revocation stay immediate and unilateral. But the VOTING SET change is an effect of the admin action that is sequenced by a majority of the old set: the admin alone can enrol a machine (it can send and be allowed at once) but cannot make it a voter, nor remove a dead voter from the count, without a majority of the old voters awake. That is a real limit on "admin actions need no consensus"; the user must be told (section 2). Failure mode: no majority of the old set awake or alive = permanent majority loss.

**Break-glass (later task, user said yes, not a priority).** One paragraph: an admin document `shrink` (name INVENTED, `machine admin network shrink`) declares a new voting set and a new genesis anchor; entries decided only on lost machines are lost; said in `machine status`. It is an admin document and bypasses no guarantee of the log for machine commands decided under the previous set.

**Anchor and replay trust.** `log-anchor` admin document (INVENTED): `{networkId, index j, hash of slot value j, voting set at j}` signed by the admin key. Anchor 0 is the genesis (`prev` of slot 1 = its hash). A new or replaying machine trusts anchors, not history before them, and verifies certificates from the latest anchor forward against the voting set the markers define. Forgery gap (revoked old majority signs a suffix): a replayer counts only signers it does NOT hold as revoked; a certificate left without a majority of the voting set is refused; a command whose origin it holds as revoked is REFUSED (`skipped:origin revoked`), never "applied and flagged". Cost: a later replay can skip legitimate older commands of a now-revoked origin, so machines may differ; mitigation INVENTED: the admin revocation of a machine that ever voted is accompanied by an anchor at the signing machine's decided index, so history before it is trusted (O-3). Revocation entries carry only `{uuid, serial}` (`revocation.ts:12` [V]): no log floor exists.

## 8. Validation and outcomes

| Class | Examples | Rule |
|---|---|---|
| Deterministic, at FIRST accept only (section 5) | schema; command signature; origin enrolled and not revoked in the voter's admin documents; origin's right for the alias (message-rights row); alias NAME known; size; `notAfter` not passed; `proposalId` not decided | failure: no accept; never commits |
| Apply-time, per machine | local command failure; local allow refusal (the executor also runs its own allow check); alias unknown here; origin revoked (section 7) | recorded per machine with cause and fix: `failed`, `skipped:<reason>`; never silent. NEVER `notAfter` |
| Missing admin document | voter lacks manifest, alias table or settings document | refuses `rights-differ` or `alias-unknown-here` naming the document, attaching it when it can; the command stays pending: liveness only, never safety |

Dependency (block D): the message-rights manifest and the alias table are admin documents; the manifest is NOT distributed yet (`distributed-mode.md` step 5 [V]). Until block D, `distribute` is not shippable (O-7). "Same order" is not "same result".

Waiting vs expiry: a pending command is never failed by waiting. At `notAfter` the ORIGIN reports `skipped(reason: expired)` to the sender explicitly (outbox status, `machine status`); there is no silent drop.

Mapping to tool-visible states (`wrapper-contract.md`): not enough voters reachable, voting-set markers pending, or a missing admin document: `pending(reason, machines)`; waiting for a human (in-doubt): `pending(reason: waiting for a human decision)`; applied: `done`; `skipped:<reason>`; `failed(cause, fix)`.

## 9. Settings (no hardcoded constants)

Agreement-affecting settings are identical on every voter: an admin-signed network-settings document (INVENTED; `distributed-mode.md:153` mentions admin-signed network settings [V]). Local ones live in the machine config. Defaults marked proposed are guesses to measure.

| Setting (INVENTED names) | Default | Where |
|---|---|---|
| `log.maxEntryBytes` | 16 KiB (`appMessage.ts:17` [V]) | network |
| `log.quorumWarnAfter` | proposed 10 min | local |
| `log.backoffMinMs`, `log.backoffMaxMs` | proposed 200, 5000 | local |
| `log.hintDelayMs` | proposed 1000 | local |
| `log.quotaPerOriginPerMinute` | 120 (cf. `MAX_APP_MESSAGES_PER_MINUTE`, `appMessageWire.ts:60` [V]) | network |
| `log.fetchPageBytes` | one frame | local |
| `log.storageWarnBytes`, `log.storageWarnEntries` | proposed 64 MiB, 10000 | local |
| `log.wakeRatePerHour` | proposed 6 per machine; no existing limit found | local |
| `log.dedupeKeepDays` | follows `notAfter`, at most 30 | network |

## 10. Rights and security

Rights: the per-alias distribute right is a row in the RECEIVER's admin-signed message-rights manifest (`messageRights.ts`: `MESSAGE_RIGHTS_DOMAIN:10`, `rightFor:143` [V]); the executor also runs its own allow check; an entry is never authority (hard rules 3, 4).

Threat rows, PLANNED (next free ids after T-179 proposed in `carriers.md`; `threat-model.md` highest is T-171, grep; do not edit it; hard rule 10: none `Open` at ship):

| Planned id | Threat | Mitigation |
|---|---|---|
| T-xxx-a | Voter equivocation or state loss: same ballot, two values | signed accepts; proof = persistence fault, not intent; stop and re-enrol |
| T-xxx-b | Forged or replayed promise, accept | signed over `(slot, ballot, hash)`; justification of signed promises |
| T-xxx-c | Proposer forks the log | majority intersection, adoption, `prev` chain |
| T-xxx-d | Command replayed at another slot | `proposalId` dedupe at voters and at apply |
| T-xxx-e | Revoked origin or voter | immediate local refusal; replay refuses (section 7) |
| T-xxx-f | Voting set changed by a stolen admin document | markers verified by admin signature; one machine per marker |
| T-xxx-g | Flooding by an allowed origin | `log.quotaPerOriginPerMinute`, entry cap |
| T-xxx-h | Alias args inject a command | alias NAME only; whitelist at the executor |
| T-xxx-i | Wake abuse from the outbox | D-K5b, `log.wakeRatePerHour`, audit |
| T-xxx-j | Forged anchor or snapshot | admin-signed anchor only |
| T-xxx-k | Every command visible on every machine | P-2 decided; sealed per addressee on carrier paths (rule 11) |
| T-xxx-l | Ballot duel as denial of service | per-origin prepare rate cap; backoff |
| T-xxx-m | Human `resolve --skip` hides a lost effect | audited; entry stays listed as resolved by a human |
| T-xxx-n | Restored machine votes with old state | amnesia detection (section 5) |

Hard rules: 3, 4, 8 (audit: index, topic, alias name, origin, proposalId, outcome; never args), 11, 1 (new frames on the existing peer channel).

## 11. Reused vs replaced from built work

| Built piece | File | Verdict | Note |
|---|---|---|---|
| Envelope, domains, caps, id shape | `machine-core/src/appMessage.ts` (`:14,17,21,23,53`) | generalise | Command is a new signed body; sign/verify and seal helpers reused |
| Dedupe | `appMessageDedupe.ts` (`beginConsume:42`, cap `:10`) | reuse the begin/finish shape | Key `proposalId`; cap becomes a setting tied to `notAfter` |
| Outbox | `appMessageOutbox.ts` (`enqueueOutbox:37`, cap `:9`) | generalise | Holds undecided commands; done = decided |
| Signer | `signAppMessageAck` (`appMessage.ts:201`) | reuse | Accepted, promise, applied-up-to |
| Frames | `appMessageWire.ts` | generalise | New: prepare, promise, accept, accepted, decide, decided?, fetch, behind; sizes UNVERIFIED |
| Rights manifest | `messageRights.ts` (`rightFor:143`, `quorumK:161`) | reuse `rightFor`; replace `quorumK` and `k` | majority of the voting set (D-P1b) |
| Grant code | `taskClaim.ts` (`decideGrant:90`, `collectQuorum:162`, `VoterState:67-71`, `granted` keyed `<task>#<epoch>`) | generalise | Grant-once becomes promise/accept `{promised, accepted}` per slot, persisted before send; epoch, lease, task rules leave this layer |
| Replicated store | `replicatedStore.ts` (`admitTaskWrite:88`, `planSync:141`) | keep for non-ordered keys | Claims and commands leave it |
| Claim keys | `parseTaskKey`, `buildClaimWrite` (`taskClaim.ts:209`), `admitClaim:242` | replace | The claim is a tool alias command ordered by the log (O-2) |
| Carriers | `carry.ts` (`checkCarriedDocument:93`, `CARRY_NOT_CARRIED_KINDS:80`) | new kind `app-message`, origin-key check | Carries commands before decision; not log catch-up (`fetch`). Relay inbox out of scope. A carrier is an online third machine |
| Direct send | `cliAppMessage.ts` (`runSend:176`), `appMessageSend.ts` (`sendAppMessage:44`) | keep | The `send` transport |

## 12. Open points

| # | Point | State |
|---|---|---|
| O-1 | Dueling proposers: probabilistic liveness; backoff and hint values to measure | UNVERIFIED, S3 |
| O-2 | Remove the claim key family from built code; the task wrapper's claim and lease spec | task-owner |
| O-3 | Anchors at revocation; revocation floor in the log; registration expiry by time; that a machine keeps every registration and revocation it held | UNVERIFIED |
| O-4 | Snapshot content, bootstrap of a new machine, whether revoked registrations are kept | UNDESIGNED |
| O-5 | Payload over 16 KiB by reference | UNDESIGNED |
| O-6 | Multi-entry atomicity: other commands can interleave between i and i+1 | open |
| O-7 | Distribution of the manifest and alias table as admin documents (block D) | open, blocks shipping |
| O-8 | Real values of the settings | open |
| O-9 | Verb name: `machine distribute` vs `machine admin distribute` | open |
| O-10 | Network id source (`adminKeyId`?) and behaviour across an admin key change | UNVERIFIED |
| O-11 | Size and rate of the signed promises in a justification | UNVERIFIED |

## 13. Contradictions with existing specs (not edited)

| Spec | Statement | Conflict |
|---|---|---|
| `distributed-mode.md` 6.2, 6.3 | Claim key family, fold winner, epoch grant, lease in machine | replaced; lease moves to the task wrapper |
| `distributed-mode.md:155` | Failed claim blocks the task up to 12 min | no grant outlives its slot; 12 min was a lease expiry, now task-level |
| `distributed-mode.md` 6.1 | Dedupe cap 4096 on message ids | dedupe by `proposalId` |
| `distributed-mode.md` K5 and wake text | Wake OFF by default | superseded by D-K5b |
| `decisions.md` D-P1 | `k` in the manifest | superseded by D-P1b; code `quorumK` (`messageRights.ts:161`) still follows D-P1 |
| `command-aliases.md` section 2 | Aliases are per-target policy bodies | "alias known" needs O-7 |
| `distributed-mode.md` "Decided 2026-12-25" | "the grant carries the directory version it counted" | replaced: the voting set comes from markers in the log |
| user principle (admin needs no consensus) | admin actions signed, distributed, applied | section 7 sequences the voting-set effect; rights stay immediate |
| `C:/Workspace_Tooling/_coordinator/.claude/docs/work-cluster-goal.md:9` [V] | "switching transport is a configuration choice" (same line: transports are not equivalent) | false for uniqueness and shared sequence: `wrapper-contract.md` section 7 |

## 14. Simulation acceptance S3

Pure, seeded, `machine-core`, no I/O; each a test written first. Order is the priority order.

| # | Scenario | Pass when |
|---|---|---|
| e | Fork and stale majority across a directory change: markers, the old counterexample (N=3, two enrolments), A and B asleep on the old set, markers decided in any order and batch | no slot ever has two values; a new machine is not a voter before its marker; with the old majority absent, nothing decides and commands stay pending |
| h | Lost counter and lost disk: restore an old state on one voter, crash between persist and send, 1/1 (N=2), 1/1/1 (N=3), 2/1/1 (N=4) splits; liveness N=2..5 | the equivocation proof appears and the machine stops voting and re-enrols; no second value decided if detected before it joins a majority; fair scheduler decides within bounded ballots; adversarial duel without backoff shows the livelock |
| k | Adopted-then-invalid value (expired `notAfter`, origin since revoked, right removed) | the slot still decides the adopted value; apply records per-machine `skipped:<reason>` except `notAfter` never checked |
| l | Orphan slot: a voter accepted at i, never learned the decision | it asks, learns or re-runs slot i, then votes at i+1; no stall |
| m | Digest divergence stall: machines hold different admin documents | refusals carry the documents; one round trip converges; the voting set is never affected |
| n | Throughput at N=4 with 2 awake | zero commits, commands pending, none lost; after a third wakes they drain in order |
| o | Forged old-directory suffix at replay (revoked old majority) | refused; a replayer with an anchor accepts only from the anchor forward |
| a | Random proposals from every origin and proposer, delay, drop, duplicate, N=2..5 | same sequence everywhere; no two values at one index |
| b | 2/2 then 3/1 partition, then heal | 2/2 decides nothing; 3-side decides; the 1 catches up in order |
| c | Machine off for days | catch-up in pages, certificates verified; compaction only after all acked and an anchor |
| d | Duplicate delivery, lost ack, command decided at two slots, crash between record and apply | applied once; the second is `duplicate`; the crash is `in-doubt` and pauses only that machine |
| f | Clock skew on one machine | order unchanged; nothing orders by a clock; `notAfter` only at first accept |
| g | Deterministic-invalid command; non-deterministic failure on one machine | the first never commits; the second recorded per machine |
| i | Revoked origin | pending commands refused at once; entries signed by it refused at replay |
| j | Adoption | a value accepted by one voter at a lower ballot is adopted by a later proposer |
