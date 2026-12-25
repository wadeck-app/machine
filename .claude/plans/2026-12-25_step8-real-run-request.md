# Request: transport-only pre-test of direct send (step 8)

Scope: transport only. A real task (yoga6 -> worker -> flow run -> result) is a LATER run, after the FLOW-93 worker loop and `task assign` exist.
UNVERIFIED = not checked from yoga6 today. NOT BUILT = the verb or behaviour does not exist yet.

## 1. What you approve: ONE signature

You type one command on yoga6 and your admin passphrase once:

```
machine admin message-rights set --file C:/Workspace_Tooling/machine/.claude/plans/step8-rights.json
```

NOT BUILT: `set` does not exist (see section 6). The file (written by the coordinator, read it before signing) holds `k: 2` and, for each of the 4 directed pairs, the 5 topics:

| Pair | Topics |
|---|---|
| yoga6 -> mac-m2, mac-m2 -> yoga6, yoga6 -> thinkcentre, thinkcentre -> yoga6 | `task`, `task-result`, `flow-request`, `flow-result`, `worker-registration` |

20 rights in total, K = 2. This only lets those machines SEND those topics to each other. It allows no command, no flow, no policy change.

Expected output (to be built to match): the `[ok]` summary line with the new serial, one `widened (signed by the admin): ...` line listing the 20 rights by machine name, and a note that the manifest is carried to the other machines. Nothing else is typed by you.

## 2. What the coordinator runs, after your approval (no passphrase)

| # | Where | Action |
|---|---|---|
| 1 | mac-m2 (ssh) | `machine cli update`, `machine --version` (restarts its daemon) |
| 2 | both | `machine admin message-rights --list`: same serial and rights once the manifest arrived (read-only) |
| 3 | yoga6 | `machine send mac-m2 task --key t1 --json` with a no-op payload: `acked`, `delivery:"handled"` |
| 4 | yoga6 | same `--key t1` again: `delivery:"duplicate"`, mac-m2 inbox still holds one |
| 5 | mac-m2 | `machine send yoga6 task-result ...` (return leg, small payload) |
| 6 | mac-m2 | `pmset sleepnow`; yoga6 `machine ping mac-m2` confirms asleep |
| 7 | yoga6 | `machine send mac-m2 task --key t2 --wake --lifetime 5m --json` (no-op, wake allowed): wakes mac-m2, then acked |
| 8 | yoga6 | `machine outbox --json` empty; a forced `outbox flush` delivers a message left waiting |
| 9 | yoga6 | a message sent WITHOUT `--wake` to the sleeping mac-m2: exit 0, `queued`, no wake packet (block A). `--wake` is off by default, so "no-wake" = leave it out |
| 10 | both | `machine inbox --json` and `machine inbox ack <id>` to clean |

Presence topics never wake a machine. thinkcentre is only in the manifest; no message is sent to it (it is reachable now, UNVERIFIED that it has the build).

## 3. Load and duration

- At most 8 messages, each a few bytes (limit 16 KiB, cap 20). LAN only. CPU negligible.
- Duration: a few minutes, plus at most 90 s waiting for the wake (4 unicast + 4 broadcast packets, per `machine peer connect mac-m2 --show`).
- Nothing stays running afterwards; the daemons' outbox retry stops once the outbox is empty.
- Stop: tell the coordinator, or Ctrl+C a running send (the message stays in the outbox and expires after `--lifetime`).

## 4. Undo: ONE signature

`machine admin message-rights set --file <empty-rights.json>` (K unchanged, no right): every app message is refused again. Needs the same `set` verb. Files left, harmless: `app-message-outbox.json`, `app-inbox.json`, `app-message-handled.json`, audit lines. No policy, allow list or enrolment is touched.

## 5. What the run proves, and does not

Proves (if every check passes):
- the manifest signed once on yoga6 arrives on mac-m2 by itself (block D, in-process tests only today: UNVERIFIED on real machines);
- direct send yoga6 -> mac-m2 is acked, handled once, a repeated key is a duplicate;
- a message left waiting is delivered by the daemon outbox flush;
- a no-op `task` sent with `--wake` wakes a sleeping mac-m2 and is delivered;
- a message without `--wake` never wakes.

Does NOT prove: a task executing, a worker, a flow, a result produced by a flow, quorum or claim, K behaviour, thinkcentre, wake in other conditions (battery, lid closed, Wi-Fi).
Only `task` has a handler in the code I read earlier (stores into `app-inbox.json`). Handlers for `task-result`, `flow-*`, `worker-*`: UNVERIFIED, may be absent. Checks 5 and 9 need them, otherwise the answer is `no handler`, shown as is.

## 6. Today: k and allow are separate signatures

Evidence: `packages/machine-cli/src/adminMessageRights.ts:115-118`. Each call does one `unlockAdminKeyRetry` (passphrase), one `signMessageRights`, one `installMessageRights`. `k` and each `allow`/`remove` are separate calls with a bumped serial (line 100). `allow` also refuses until K exists. The old plan needed 3 signatures (k, 2 allows) and now 25 (k + 24 allows) without a batch verb.

Needed, NOT BUILT: `machine admin message-rights set --file <json>`, file `{ "k": 2, "rights": [{ "origin", "receiver", "topics": [...] }] }`, ONE unlock and ONE signed manifest, replaces the previous state, prints the widenings, distribution as in block D. Alternative: repeated `--allow <topic> <origin> <receiver>` in one call.

## 7. Prerequisites

| Item | Status |
|---|---|
| yoga6 build `2026.12.24-593-4e4da74f` (steps 6, 7), daemon running | VERIFIED |
| yoga6 admin key file present, no manifest yet | VERIFIED |
| mac-m2 reachable directly (453 ms), wake config present (MAC, 90 s) | VERIFIED |
| thinkcentre reachable directly | VERIFIED (status, earlier today) |
| `set` verb | NOT BUILT |
| Block D distribution (commit pending, files modified in the working tree) | NOT BUILT as a released build; in-process tests only |
| mac-m2 and thinkcentre on a build with block D | UNVERIFIED (step 1 installs only what is published: needs the commit pushed and published) |
| mac-m2 trusts the same admin key | UNVERIFIED |
| mac-m2 wakes on a magic packet | UNVERIFIED (never measured, spec connectivity.md) |
| ssh to mac-m2 for the coordinator, `pmset` usable there | UNVERIFIED |
| Handlers for topics other than `task` | UNVERIFIED |
