# Request: first real run of `machine distribute` v1 (ordered log of notes)

Machines: yoga6 (here), mac-m2, thinkcentre. Conventions and ssh/trust prerequisites: `2026-12-25_step8-real-run-request.md` (not repeated). UNVERIFIED = not checked today.

## What you do: ONE action

On yoga6, after I tell you step 0 passed:

```
machine admin message-rights set --file C:/Workspace_Tooling/machine/.claude/plans/distribute-v1-rights.json
```

You will see:
1. `Changes to sign (...)`: `K: (none) -> 2` and 42 lines `+ <from> -> <to>: <topic>` (6 directed pairs among the 3 machines x 7 topics `log-prepare`, `log-promise`, `log-accept`, `log-accepted`, `log-decide`, `log-fetch`, `log-entries`).
2. Your admin passphrase prompt, once.
3. `[ok] message rights set ...: 42 rights, K = 2 (serial N)`, a `widened (signed by the admin)` line, then a per-machine delivery report. A machine that could not be told is named with the exact retry and the command exits non-zero (the signature stays).

Read the JSON first. It only lets these machines send those 7 topics to each other: no command, flow or policy. It is the first manifest (yoga6 holds none). Nothing else is asked of you.

## What I do (after your approval, no passphrase)

| # | Where | Action |
|---|---|---|
| 0 | yoga6 | publish green, `machine cli update`, then `machine admin message-rights set --help` must show `--file` (build `2026.12.24-593-4e4da74f` may lack it): else I stop and report |
| 1 | thinkcentre | offline (last contact 48 min): `machine wake thinkcentre` (sends the magic packet and waits; exit 0 = answers, 1 = not). Measured delay ~8 s. Needs its MAC configured (`machine peer connect thinkcentre --show`): UNVERIFIED |
| 2 | mac-m2, thinkcentre | `machine cli update`, `machine --version` (restarts the daemon) |
| 3 | all 3 | `machine admin message-rights --list`: same serial, 42 rights |
| 4 | each | `machine distribute note add "from <name>"`, then `note list` on all 3 |
| 5 | yoga6 + thinkcentre | two `note add` started together |
| 6 | mac-m2 | `pmset sleepnow`; yoga6 `note add "while asleep"` (2 of 3 reachable: commits) |
| 7 | yoga6 | `machine wake mac-m2` (exit 0 when it answers, measured ~1.3 s; the explicit command skips the automatic-wake cooldown), then `note list` on mac-m2 |

The log never wakes a machine by itself (probe is a plain connect, `logWiring.ts`): step 7 is manual. A `log-decide` for a sleeper is kept in the outbox up to 7 days.

## Load, duration, changes

- A few notes under 100 bytes, LAN only, negligible CPU. About 10 minutes plus wake waits.
- Written on each machine: the signed manifest, `<configDir>/log/` (stores and `notes.json`; other file names UNVERIFIED), outbox entries, audit lines. mac-m2 and thinkcentre get a new build; yoga6 gets one too (step 0).
- Daemons keep running afterwards. No policy, allow list or enrolment touched.

## Undo

- Rights: `machine admin message-rights set --file <file with {"k": 2, "rights": []}>` (one signature): the log topics are refused again.
- Notes: `machine stop`, delete `<configDir>/log/` on the machine(s). Deleting one machine's `notes.json` only makes it rebuild from the log.
- Irreversible: signed serials (the next is just higher), audit lines, and `machine cli update` (no downgrade verb found: UNVERIFIED; old build only by manual reinstall).

## Stop

`machine stop` on a machine (sends `quit`, up to 5 s). Ctrl+C on a running `note add` leaves the command queued; `machine distribute result <id>` shows it. Tell me and I stop all three.

## Proven, not proven

Proven: in-process tests only (3 nodes in one process, commits `0257914`, `b8c0199`) and the simulation in the spec.
Not proven: the real wire with these topics, rights delivery to the other machines, concurrent proposers over real latency, catch-up of a machine that slept, wake from yoga6 on these machines. Not built: crash and in-doubt handling. Not in this run: partitions. Defaults used: probe 1.5 s, reply 5 s, 30 attempts max.

## Success criteria (all must hold)

1. After step 4 the 3 `note list` outputs show the same notes in the same order, same `appliedUpTo`.
2. Step 5: both commands end `done`; both notes are on the 3 machines in the same order (either order is fine).
3. Step 6: `note add` is `done` with mac-m2 asleep; after step 7 mac-m2 lists the same notes within 2 minutes, with no command beyond the wake.

Any `failed`, `not-allowed`, divergent list or error: I stop, show it as is, and do not retry without your word.
