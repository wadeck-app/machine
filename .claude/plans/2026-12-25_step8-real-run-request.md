# Request: first real run of direct send (step 8)

Machines: yoga6 (sender, admin) and mac-m2 (receiver). thinkcentre, midgard2 and pc-wfollonier are not touched.
UNVERIFIED = I could not check it from yoga6 today.

## 0. Read first: what is NOT built

- Only the `task` topic has a handler (`daemonEntry.ts`: one `register('task', ...)`). The handler stores the message in `app-inbox.json`. It runs no flow and no command.
- There is no `result` topic. The "result returns" leg is done as a second message, topic `task`, sent from mac-m2 to yoga6. It proves the return path, not a result protocol.
- The rights manifest is stored on the signing machine only and is not distributed. It must be copied to mac-m2 by hand (section 2, step 3).
- Not part of this run: quorum, claim, state, sync, flow execution.

## 1. What the run proves

A message created on yoga6 reaches mac-m2 even when mac-m2 sleeps, is stored once (a resend with the same key is a duplicate, not handled twice), and a reply from mac-m2 reaches yoga6.

## 2. Commands, in order

Passphrase = your admin passphrase, typed at the prompt. 3 signatures to start, 2 to undo (section 7).

| # | Where | Command | Effect |
|---|---|---|---|
| 1 | mac-m2 | `machine cli update`, then `machine --version` | Installs latest build, restarts its daemon. No signature. |
| 2 | yoga6 | `machine admin message-rights k 2` | SIGNATURE 1. K = 2 (K must be set first; this run does not use it). Creates `message-rights.json`. |
| 2b | yoga6 | `machine admin message-rights allow task yoga6 mac-m2` | SIGNATURE 2. yoga6 may send `task` to mac-m2. |
| 2c | yoga6 | `machine admin message-rights allow task mac-m2 yoga6` | SIGNATURE 3. mac-m2 may send `task` to yoga6 (return leg). |
| 3 | yoga6 to mac-m2 | copy `~/.config/machine/message-rights.json` into mac-m2's config dir, by hand (scp or USB) | Gives mac-m2 the signed manifest. The file is signed: a copy that is altered is refused. No signature. |
| 4 | either | `machine admin message-rights --list` | Read-only. Same serial and rights on both. |
| 5 | yoga6 | `machine send mac-m2 task --stdin --key run1 --json` (small text on stdin) | Awake case. Writes the outbox first, sends, waits for the signed ack. |
| 6 | mac-m2 | `machine inbox --json` | Read-only. Shows the message. |
| 7 | mac-m2 | `machine send yoga6 task --stdin --key reply1 --json` | Return leg. |
| 8 | yoga6 | `machine inbox --json` | Read-only. |
| 9 | yoga6 | repeat step 5 with the same `--key run1` | Duplicate case. |
| 10 | mac-m2 | `pmset sleepnow` (or wait for idle sleep), then `machine ping mac-m2` on yoga6 to confirm it is asleep | Sleeping case set-up. |
| 11 | yoga6 | `machine send mac-m2 task --stdin --key run2 --wake --json` | Wakes mac-m2 with the magic packet (config below), then sends. |
| 12 | yoga6 | `machine outbox --json` | Must be empty. |

Wake config of mac-m2 on yoga6 (`machine peer connect mac-m2 --show`): type `ping-if-not-reachable-magic-packet`, MAC 9e:25:3e:26:bd:a3, address 172.22.22.127:47921 (pinned), total wait 90 s, 4 unicast + 4 broadcast packets, probe window 10 s.

Nothing signs, sends or wakes outside this table. `--wake` is off by default; only step 11 uses it.

## 3. Prerequisites

| Item | Status |
|---|---|
| yoga6 build contains steps 6 and 7 | VERIFIED: `2026.12.24-593-4e4da74f`, daemon running with that version. (Your note said "2026.12.25 build"; the installed one is the 12.24 build of the same commit.) |
| yoga6 has no manifest yet | VERIFIED: `message-rights.json` absent, `--list` says every app message is refused |
| yoga6 admin key present | VERIFIED: `_secrets_/admin.key.json` exists (content not read) |
| mac-m2 reachable now | VERIFIED: direct, 453 ms, 172.22.22.127 |
| mac-m2 build contains steps 6 and 7 | UNVERIFIED (needs step 1 and `machine --version` there: older builds do not know `app-message` frames) |
| mac-m2 daemon restarted on the new build | UNVERIFIED (`machine cli update` restarts it, per its help) |
| mac-m2 trusts the same admin key | UNVERIFIED (expected: same network, the manifest is checked against that key) |
| mac-m2 config dir path | UNVERIFIED (default `~/.config/machine`, or `MACHINE_CONFIG_DIR`) |
| mac-m2 wakes from sleep on a magic packet | UNVERIFIED. The connectivity spec lists "the Mac wakes on a magic packet at all" as not measured. Needs "Wake for network access" on, probably AC power and Ethernet. If it fails, steps 11-12 fail and nothing else is affected: the message waits in the outbox. |
| yoga6 daemon needed for send | UNVERIFIED that `send` needs it (running anyway) |
| Carriers on or off | UNVERIFIED and not needed: direct LAN dial only |
| mac-m2 asleep by itself within a minute idle | UNVERIFIED (idle-suspend on mac-m2 not checked); step 10 forces it instead |

## 4. Load

- 4 to 6 messages, each a few bytes (limit 16 KiB, under the 20 messages cap).
- LAN only, 172.22.22.x. No relay traffic expected (UNVERIFIED).
- CPU negligible. About 10 to 20 minutes, mostly typing. The wake wait is at most 90 s.
- No background load after the run: nothing new runs. The outbox retry happens only inside the running daemons and stops once the outbox is empty.

## 5. What changes

| Machine | Files created or changed |
|---|---|
| yoga6 | `message-rights.json` (signed), `app-message-outbox.json` (empty at the end), `app-inbox.json` (the reply), `audit.log` lines |
| mac-m2 | `message-rights.json` (copied), `app-inbox.json` (the 2 or 3 task messages), `app-message-handled.json` (ids already handled), `audit.log` lines |

- Payloads are never written to the audit log (help text of `send`).
- No policy widening, no allow-list change, no command allowed on mac-m2. A message can only reach the `task` handler, which stores it.
- Not touched: policy, allow sets, enrolment, `sent-sets.json`, other machines, any firewall or power setting (the Mac power option is only read by you).

## 6. Checks and expected results

| Step | Expected |
|---|---|
| 2, 2b, 2c | `[ok] ...` and a `[warn] stored on this machine only` line (expected). 2b and 2c print "widened (signed by the admin)" |
| 4 | `K = 2 of N machines`, `yoga6 -> mac-m2: task`, `mac-m2 -> yoga6: task`; the same on both |
| 5 | exit 0; JSON `status:"acked"`, `delivery:"handled"`, `peer:"mac-m2"`, `topic:"task"`, `attempts:1` |
| 6 | one message, `status:"received"`, `topic:"task"`, `payloadBase64` decodes to what you sent |
| 7, 8 | exit 0 `acked/handled`; the message shows in yoga6's inbox |
| 9 | exit 0, `delivery:"duplicate"`; mac-m2 inbox still holds ONE message for key `run1` |
| 11 | exit 0, `acked`, `handled`. If the wake fails: exit 1, `status:"waiting"`, `reason`, `fix` filled, message in the outbox |
| 12 | `{"messages":[]}` |

Failure shapes: exit 1 = waiting (do not resend, run `machine outbox flush`); exit 2 = usage; exit 3 = unknown machine. A refused right (`not-allowed`) prints the exact `allow` command to run. Any mismatch is reported as is, no retry loop.

Sleeping-case extra: run `machine wake mac-m2` once before step 11 if you want the measured wake time alone (it sends magic packets, so only on your word).

## 7. Stop and undo

- Stop at any step; nothing runs in the background.
- Remove the rights (2 signatures): `machine admin message-rights remove task yoga6 mac-m2` and `machine admin message-rights remove task mac-m2 yoga6`. Copy the new `message-rights.json` to mac-m2 again, or delete the file there (every app message is then refused).
- K stays at 2 and is harmless: or delete `message-rights.json` on both machines to return to "no manifest".
- Stuck message: `machine outbox --json` to list it; it leaves on ack or expiry (`--lifetime`, 24 h default). No remove-one command was found: UNVERIFIED that one exists, so use a short `--lifetime 5m` for the sleeping case.
- Inbox: `machine inbox ack <id>` per message on each machine.
- Kill nothing. Do not restart the daemons again.

## 8. Stays unproven after the run

- A real flow or command run from a task, claim, quorum, K behaviour, state sync, replication.
- A result protocol (only a plain `task` reply is shown).
- Distribution of the manifest by the network (done by hand here).
- Wake of mac-m2 in other conditions (battery, lid closed, Wi-Fi), and any machine other than mac-m2.
- Messages above a few bytes, many messages, a daemon crash in the middle (covered by tests only), the in-doubt case.
- Windows to macOS crypto and file locking beyond this single pair.
