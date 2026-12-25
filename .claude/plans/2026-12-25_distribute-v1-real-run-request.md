# Request: first real run of `machine distribute` v1 (ordered log of notes)

Same machines, same conventions as `2026-12-25_step8-real-run-request.md` (UNVERIFIED = not checked today; its section 7 prerequisites on ssh, admin key, trust, `pmset` still apply and are not repeated).
Machines: yoga6 (here), mac-m2, thinkcentre. Names yoga6 and mac-m2 come from the step 8 request; `thinkcentre` is UNVERIFIED (check `machine list` before signing).

## 1. What runs and where

You, on yoga6, ONE signature and your admin passphrase once:

```
machine admin message-rights set --file C:/Workspace_Tooling/machine/.claude/plans/distribute-v1-rights.json
```

The file (read it before signing) has `k: 2` and 42 rights: every directed pair among the 3 machines, 7 topics each (`log-prepare`, `log-promise`, `log-accept`, `log-accepted`, `log-decide`, `log-fetch`, `log-entries`, same as `LOG_TOPICS` in `logService.ts`). It only lets them send those topics to each other.
`set` REPLACES the whole manifest: if the step 8 rights were already signed, they are removed (merge them into the file first; UNVERIFIED whether step 8 ran).
Expected: `Changes to sign` with 42 `+` lines, `[ok] message rights set ... 42 rights, K = 2`, a `widened` line.

Me, after your approval, over ssh (no passphrase):

| # | Where | Action |
|---|---|---|
| 1 | mac-m2, thinkcentre | `machine cli update`, `machine --version` (restarts the daemon) |
| 2 | all 3 | `machine admin message-rights --list`: same serial and 42 rights |
| 3 | each of the 3 | `machine distribute note add "from <name>"` |
| 4 | all 3 | `machine distribute note list`: compare |
| 5 | yoga6 + thinkcentre | two `note add` started at the same time (simultaneous submits) |
| 6 | mac-m2 | `pmset sleepnow`; from yoga6 `note add "while asleep"` (2 of 3 reachable: commits) |
| 7 | mac-m2 | wake it (how: UNVERIFIED, the log never wakes it by itself; `machine wake` exists), then `note list` on mac-m2 |

## 2. Load, duration, changes

- A few notes, each under 100 bytes; LAN only; CPU negligible. About 10 minutes, plus the wake wait (up to 90 s).
- Written on each machine: the signed rights manifest, `<configDir>/log/` (voter, counter, decided, applied stores, `notes.json`, UNVERIFIED exact file names), outbox entries (`log-decide` kept up to 7 days for a sleeping machine), audit lines. No policy, allow list or enrolment is touched.
- mac-m2 and thinkcentre get a new build (step 1).
- The daemons keep running afterwards; nothing loops once the outbox is empty.

## 3. Undo

- Rights: `machine admin message-rights set --file <file with {"k": 2, "rights": []}>` (one signature): all log topics are refused again.
- Notes: stop the daemon, delete `<configDir>/log/` (including `notes.json`) on each machine. Deleting only one machine's `notes.json` makes it rebuild from the log; deleting all three removes the history.
- Irreversible: the signed serials stay (the new one is just higher). `machine cli update` cannot be undone: no downgrade verb in what I read (UNVERIFIED); old build only by reinstalling by hand. Audit lines stay.

## 4. How to stop

`machine stop` (stops the local daemon, `cli.ts`: sends `quit`, up to 5 s). A running `note add` can be interrupted with Ctrl+C: the command stays queued, `machine distribute result <id>` shows it. Tell me and I run `machine stop` on each machine.

## 5. Proven, not proven

Proven: in-process tests only (3 nodes in one process, commit `b8c0199`, core `0257914`), plus the simulation in the spec.
Not proven (first real run): the real wire, signed app-messages with these topics, rights distribution to mac-m2 and thinkcentre (block D, in-process tests only), catch-up of a sleeping machine, concurrent proposers over real latency, crash or in-doubt handling (not built), partitions (not part of this run).
Settings used are the defaults (`log-settings.json` absent): probe 1.5 s, reply 5 s, 30 attempts max. `distribute-settings.json` absent: default `waitSeconds` (value UNVERIFIED).

## 6. Success criteria (all must hold)

1. After step 4 the 3 `note list` outputs show the same notes, in the same order, same `appliedUpTo`.
2. Step 5: both commands end `done`, both notes on the 3 machines, same order everywhere (the order itself may be either).
3. Step 6: `note add` done with mac-m2 asleep; after the wake, mac-m2 lists the same notes as the others within 2 minutes, with no manual command beyond the wake.

Any `failed`, `not-allowed`, divergent list or error line: I stop, show it as is, and do not retry without your word.
