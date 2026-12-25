# Ordered log of alias commands (MACH-171)

**Status:** DRAFT v3 2026-12-25. Design only: nothing built, nothing run.

| File | Contents |
|---|---|
| `ordered-log.md` | The design: what the user must know, command vs slot binding, per-slot ballots, amnesia, apply and in-doubt, voting set by markers, settings, threats (PLANNED), reuse table, open points, contradictions, simulation S3 |
| `wrapper-contract.md` | What a tool sees: four verbs, four neutral states, what each transport documents, carriers-only store-and-forward |

## Decisions in force

| Id | Decision | Source |
|---|---|---|
| D-2 | `distribute` replicates alias COMMANDS and guarantees the same order on every machine; a machine that was off applies missed commands in order on wake | user |
| D-P1b | Quorum = strict majority of enrolled non-revoked machines, no fixed K | user, `.claude/session/decisions.md` [V] |
| D-171-A | First usable version = direct `machine send`; the log plugs in later | coordinator |
| D-K5b | The right to message a receiver implies the right to wake it (rate-limited, audited, never by a carrier) | coordinator |

Not user-decided (mine, reversible): the per-slot protocol (ballots and adoption replace grant-once), entry fields, settings names, tool-state names.

## Phasing

| Step | What | Depends on |
|---|---|---|
| L0 | Simulation S3 (pure, `machine-core`, seeded) | nothing |
| L1 | Core: entry, voter, proposer, chain, apply record (no I/O) | L0 green |
| L2 | Wire frames and persistence | L1, block D (manifest distribution, O-7) |
| L3 | CLI verbs, wake from the outbox, `machine log in-doubt` | L2 |

Contradictions with existing specs: `ordered-log.md` section 12.
