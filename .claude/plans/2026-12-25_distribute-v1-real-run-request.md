# Request: first real run of `machine distribute` v1 (ordered log of notes)

> OBSOLETE (D-LOG-13, 2026-12-25): the 7 log topics are implied by enrolment; no message-rights manifest or rights file is needed. Section 1 and the rights steps below no longer apply.

OBSOLETE (2026-12-25): `distribute note add|list` was removed; the steps below no longer run as written. Use `machine distribute -- <command>` with an alias.

Machines: yoga6 (here), mac-m2, thinkcentre. All three run 2026.12.25-607-03a7b347 and answer `machine ping` (verified by the coordinator). ssh/trust prerequisites: `2026-12-25_step8-real-run-request.md`.

## 1. What you do: ONE action

On yoga6:

```
machine admin message-rights set --file C:/Workspace_Tooling/machine/.claude/plans/distribute-v1-rights.json
```

You will see:
1. `Changes to sign (...)`: 42 lines `+ <from> -> <to>: <topic>` (6 directed pairs x 7 topics `log-prepare`, `log-promise`, `log-accept`, `log-accepted`, `log-decide`, `log-fetch`, `log-entries`).
2. Your admin passphrase prompt, once.
3. `[ok] message rights set ...: 42 rights (serial N)`, a `widened (signed by the admin)` line, then a per-machine delivery report. A machine that could not be told is named with the exact retry and the command exits non-zero (the signature stays).

Read the JSON first: it only lets these machines send those 7 topics to each other (no command, flow or policy). It is the first manifest.

## 2. What happens next, without you

Notes are the demo state; each step is checked with `machine distribute note list`.

| # | Action | Success criterion |
|---|---|---|
| 1 | `machine admin message-rights --list` on all 3 | same serial, 42 rights |
| 2 | `note add "from <name>"` from each machine, then `note list` on all 3 | same notes, same order, same `appliedUpTo` |
| 3 | two `note add` started together (yoga6 + thinkcentre) | both `done`; both notes on the 3 machines, same order (either order is fine) |
| 4 | mac-m2 `pmset sleepnow`, yoga6 `note add "while asleep"` | `done` with 2 of 3 reachable |
| 5 | yoga6 `machine wake mac-m2` (about 1.3 s), then `note list` on mac-m2 | same notes as the others within 2 minutes, no command beyond the wake |

The log never wakes a machine itself (its probe is a plain connect), so step 5 is manual. A `log-decide` for a sleeper waits in the outbox up to 7 days.

Wake note: thinkcentre answered a wake after 9.6 s, and a 5 s probe window is tight (`machine peer connect thinkcentre --wake-probe 10`). I do NOT change it: I only report the timing.

Load: a few notes under 100 bytes, LAN only, negligible CPU, about 10 minutes. Written on each machine: the signed manifest, `<configDir>/log/` (stores, `notes.json`; other file names UNVERIFIED), outbox and audit lines. Daemons keep running; no policy, allow list or enrolment is touched.

Proven so far: in-process tests only (commits `0257914`, `b8c0199`). Not proven: real wire, rights delivery, concurrent proposers over real latency, catch-up after sleep. Not built: crash and in-doubt handling. Any `failed`, `not-allowed`, divergent list or error: I stop, show it as is, and do not retry without your word.

## 3. Undo and stop

- Undo rights: `machine admin message-rights set --file <file with {"rights": []}>` (one signature): the log topics are refused again.
- Undo notes: `machine stop`, delete `<configDir>/log/` on the machine(s). Deleting one `notes.json` only makes it rebuild from the log.
- Stop: `machine stop` on a machine (up to 5 s). Ctrl+C on a running `note add` leaves it queued (`machine distribute result <id>`). Tell me and I stop all three.
- Irreversible: signed serials (the next is just higher), audit lines, notes already applied elsewhere (deleted only per machine).
