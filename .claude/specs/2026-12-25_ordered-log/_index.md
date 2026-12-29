# Ordered log of alias commands (MACH-171)

**Status:** DRAFT v5 2026-12-25 (D-LOG-10, D-LOG-11 applied). Design only: nothing built, nothing run.

| File | Contents |
|---|---|
| `ordered-log.md` | The design: what the user must know, command vs slot binding, per-slot ballots, reachable-set quorum, apply and replay, settings, threats (PLANNED), reuse table, open points, contradictions, simulation S3 |
| `wrapper-contract.md` | What a tool sees: four verbs, four neutral states, what each transport documents, carriers-only store-and-forward |

## Decisions in force

| Id | Decision | Source |
|---|---|---|
| D-2 | `distribute` replicates alias COMMANDS and guarantees the same order on every machine; a machine that was off applies missed commands in order on wake | user |
| D-P1b | Quorum = strict majority of enrolled non-revoked machines, no fixed K | user, `.claude/session/decisions.md` [V]; SUPERSEDED by D-LOG-10 |
| D-LOG-9 | Quorum of an awake "view" with leave/join entries | user; WITHDRAWN |
| D-LOG-10 | Quorum = strictly more than half of the machines reachable at proposal time; the proposer probes and signs the reached set R in the proposal; a returning machine votes only after catch-up; no membership entries | user |
| D-LOG-11 | No fork guard: no gossip, freeze or `fork-resolve`; disjoint groups committing with no overlap give two histories, detected on contact as an error, no handling | user |
| D-171-A | First usable version = direct `machine send`; the log plugs in later | coordinator |
| D-K5b | The right to message a receiver implies the right to wake it (rate-limited, audited, never by a carrier) | coordinator |

Not user-decided (mine, reversible): the per-slot protocol (ballots and adoption replace grant-once), entry fields, settings names, tool-state names.

## Tool-facing block (`wrapper-contract.md`)

| Item | Rule |
|---|---|
| Time (D-LOG-5) | `at` set by the proposer, checked by every accepting node against a skew-bound setting and monotone; not a certified clock; appliers use no clock, random or file read |
| Numbers and ids | numbers assigned by the applier from state (`counter + 1`); ids derived from `proposalId`; duplicate id = `skipped(duplicate id)` |
| Side effects | `machine` fires none; the handler gets `{proposalId, origin, self, targets, at}`; per-node effects are the tool's choice, idempotent on `proposalId`, reported as outcome |
| Attachments | commands at most `log.maxCommandBytes` (136 KiB of JSON); larger by reference, UNDESIGNED (O-5) |
| Resume | opaque `position()` token stored atomically with the effect; `caught up` / `catching up` |
| Replication | `submit` only; no unordered send-to-all, no per-peer `send` loops |

## Deferred (D-LOG-7, user "applique tout"; detail: `ordered-log.md` section 15)

| Deferred | Stands in |
|---|---|
| Signed promises and justification | crash-fault model; only `accepted` signed; a compromised enrolled machine breaks safety until revoked |
| Proposer hint | randomized backoff |
| Voter amnesia detection | fsync; risk documented |
| Compaction, anchors beyond genesis | full log, warn only |
| `machine log in-doubt/resolve` | handler registration refused unless atomic state-plus-token or dedupe by `proposalId` |
| Carriers beyond piece 1 | piece 1 only |

Carriers piece 1 = core `CarryStore` holding an `app-message` for an offline addressee (commit 95e84bd; no wire, no daemon). S3: a b c d f g i j k l m n; real runs: sleep/wake, 2/2 and 3/1 partition, catch-up.

## Block table (base 90; names of blocks other than 4 and 9 not known to the author)

| Block | Items / done |
|---|---|
| 1 | 18/18 |
| 2 | 6/6 |
| 3 | 7/6 |
| 4 | 5/3 |
| 5 | 1/1 |
| 6 | 10/0 |
| 7 | 6/0 |
| 8 | 3/0 |
| 9 (R in the proposal, certificate verification) | 2/0 |
| 10 | 8/0 |
| 11 (S1/S2 4/4, S3 11/0: a b c d f g i j k l m, plus n) | 4/4 + 11/0 |
| 12 (real runs) | 4/0 + 3/0 |

## Phasing

| Step | What | Depends on |
|---|---|---|
| L0 | Simulation S3 (pure, `machine-core`, seeded) | nothing |
| L1 | Core: entry, voter, proposer, chain, apply record (no I/O) | L0 green |
| L2 | Wire frames and persistence | L1, block D (manifest distribution, O-7) |
| L3 | CLI verbs, wake from the outbox (wake rate limit already built) | L2 |

Contradictions with existing specs: `ordered-log.md` section 12.
