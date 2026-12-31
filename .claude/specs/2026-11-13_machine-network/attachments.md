# File attachments on distributed messages (MACH-347)

**Status:** v1.1 2026-12-31. Built: all sections; not yet run between two real machines. Plan: `.claude/plans/2026-12-31_machine-attachments.md`. Consumer need: task tool, 10 MB per file, 10 files per message (today 53 files, 6 MB, max 880 KB).

## 1. Decided by the user

- machine owns the files: per-machine store keyed by sha256. The signed, logged message declares `{name, size, sha256}`; bytes travel outside the log.
- The receiving machine fetches missing files from a peer, verifies them, then runs the actor with local paths. All files present before the actor runs. Tools never fetch.
- No new signature or right: a file enters a machine only as an attachment of an allowed message.
- A file may be purged once every node applied its message. A file awaited by a sleeping node is kept at most 30 days or until the store reaches 200 MB (both per-machine settings), oldest first. A send is never refused because a node sleeps. A node that missed a file marks the message failed with the cause (`machine status`) and its queue goes on.
- A send whose files alone exceed the limit is refused, naming the size and the setting.
- A machine added later gets a snapshot (MACH-348, out of scope).

## 2. Scope

| Rule | Value |
|---|---|
| Which messages | actor messages only; attachments without `actor` are refused |
| Limits (protocol constants) | 10 files per message, 10 MiB (10485760 bytes) per file, 0 bytes allowed |
| Name | one basename, 1 to 255 UTF-8 bytes, no `/` `\`, no control character, not `.` or `..`, unique in the message ignoring case. Non-ASCII allowed |
| sha256 | 64 lowercase hex |
| Wake | a fetch never wakes a machine |
| Relay, carriers | never carry file bytes |

## 3. Log body

`cmd` args become `{ text, stdin?, actor?, attachments?: [{ name, size, sha256 }] }`. Covered by the command signature and `log.maxCommandBytes`. Voters do not check file presence: quorum and order are unchanged, and the log never waits for a file.

## 4. Fetch protocol (peer channel)

Two frames on the existing authenticated channel, not app-messages (those are capped at 120 per minute and sealed).

| Frame | Fields |
|---|---|
| `blob-get` | `{ type, v: 1, sha256, offset }` |
| `blob-chunk` | `{ type, v: 1, sha256, offset, size, data }`: base64 of at most 512 KiB (about 683 KiB, under the 1 MiB frame) |
| `blob-absent` | `{ type, v: 1, sha256 }`: not held complete. Not a refusal (does not count toward the session refusal limit) |

- One request, one answer: backpressure. Resume from the length of `<sha256>.part`.
- Server: registered, non-revoked peer (re-checked per frame, as for every frame); serves only a sha256 in its index; 600 `blob-get` per peer and minute, else `refused` `rate-limited`.
- Client: one fetch at a time; 30 s per chunk; order: message author, then the other reachable machines. Writes at most `size` bytes; a wrong size or hash deletes the part, is logged and audited, and the next holder is tried.

## 5. When a node fetches, and the actor

- `cmdApplier` enqueues the message as today and records `{sha256, size, index, at}` refs. The log cursor never waits.
- Prefetch: every queued message that passes the allow check (without consuming a call) is fetched: queue heads first, then the others, each group by lowest log index. A not-allowed message fetches nothing.
- Triggers: enqueue, daemon start, peer contact (at most one per peer every 30 s), queue or policy or settings change. No retry timer.

| State of the head | Effect |
|---|---|
| files present | each re-hashed, then delivered |
| fetch running | stays `queued`; nothing reported to the origin |
| no reachable holder, or no room | `blocked`, code `attachments`, names the files, machines asked and fix; clears by itself; `skip` works |
| lost | removed as `failed`, code `attachment-lost`; the queue goes on; the machine is marked divergent (`machine distribute status --acknowledge`) |

**Lost** (only when the head; no reachable machine holds a missing file) and either:
1. every registered machine was reached in this round and answered `blob-absent`, or
2. the message is older than this machine's `attachmentKeepDays` and at least one machine answered `blob-absent` (or it has no peer: then only this age rule applies).

An unreachable machine or one that answers `unknown-message` (older build) is not an "absent".

Delivery line gains `attachments: [{ name, size, sha256, path }]`, `path` absolute = `<configDir>/blobs/<sha256>`. Read-only for the actor: it copies what it keeps before writing `done`; after `done` or `skip` the file may vanish.

## 6. Store and purge

`<configDir>/blobs/`: `<sha256>` (0600, dir 0700), `<sha256>.part`, `index.json` (`{sha256: {size, refs: [{index, at}], addedAt}}`; corrupt = the daemon stops, naming the file, as the log stores).

**Pinned** (never purged here): referenced by a message still in a local actor queue, or by a submit of this machine in progress or not yet applied (`pending.json`).

**Cap rule (no deadlock):** the files of a queue head must be fetchable if they alone fit the cap, so queued messages never hold each other out. A fetch for a head pins only that head, the other heads whose files are complete, and the submits; every other queued file is kept against age and `done` but gives way for room (after unqueued files, latest message first) and is fetched again later. A file with nothing on disk counts 0 bytes. A complete head of a blocked queue still holds its room: the block reason names it with `machine distribute skip`.

### Learning that every node is done

| Existing code | Gives | Does not give |
|---|---|---|
| `log-fetch` / `log-entries` | exchange on start, peer contact, before each proposal; unknown fields are ignored by the receiver (`logService.ts` `handle`) | `from` is the peer's DECIDED cursor, not applied or delivered |
| `log-outcome` | end of one command on one node | only to the origin; other holders learn nothing; kept up to `resultHistory` |
| Per-machine applied ack (`ordered-log.md` section 6) | nothing | not built |

So: add optional `done` to `log-fetch` and `log-entries`.

- `done` = min(applied cursor, lowest index of any queued attachment message - 1): every attachment message up to `done` has ended here (applied, refused, skipped, lost).
- Each machine stores the last `done` of each peer in `log/files-done.json`.
- A file is purged when own `done` and the `done` of every registered, non-revoked machine (left-aside included) reach its highest ref index.
- Limits: the news arrives only on contact (catch-up is rate limited to 5 min per peer); one blocked queue holds back `done` for all its later messages; an older-build or never-seen machine counts as 0. The age and size limits bound all three.

### Limits, applied to unpinned files

1. Age: newest ref `at` older than `attachmentKeepDays`.
2. Size: before an ingest or a fetch, evict oldest ref `at` first until the new bytes fit under `attachmentStoreMaxBytes` (`.part` files count at declared size).
3. No ref and no pin for 1 h (failed submit): deleted.

"Oldest" = the newest ref `at` of a file, else its arrival date. The same hash declared with another size is an error: the command fails.

Pinned files alone never exceed the cap: the submit is refused, or the fetch waits (`blocked attachments`). When pinned plus incoming bytes exceed the cap, nothing is evicted. The sweep runs at daemon start, before each ingest and fetch, on `done` received, on queue change.

## 7. Settings

`<configDir>/log-settings.json`, per machine, read without restart.

| Key | Default | Range |
|---|---|---|
| `attachmentKeepDays` | 30 | 1 to 3650 |
| `attachmentStoreMaxBytes` | 209715200 (200 MiB) | 0 to 100 GiB |

## 8. CLI and SDK

- `machine distribute --actor <name> --attach <file> [--attach <file>...] [--stdin] -- <command>`; name = file basename.
- `distribute(cmd, { actor, attachments: [{ path, name? }] })`; the SDK resolves relative paths against the caller's cwd.
- Local protocol 1.1.0 (MINOR): `distributeSubmit` gains `attachments: [{ path, name? }]`, absolute paths. The daemon copies and hashes regular files into the store, then submits; the caller may delete the source once it has the id.
- Older daemon guard: a daemon that ignores the field would send the message without files. CLI and SDK first call the new command `blobStatus` `{ protocol }`; unknown = `DaemonTooOldError`, nothing submitted (pattern of `requireActors`).
- `blobStatus` answers `{ ok, files, bytes, maxBytes, keepDays, waiting: [{ id, actor, missing }], lost: [{ id, cause }] }`.
- `machine status` (daemon running, machine enrolled): warns on DIVERGENT (with the lost messages, only while divergent), blocked queues and waiting messages; one line of store usage. `--json` adds `log`, `actors`, `attachments`.
- `machine distribute status` shows waiting and lost messages per queue.

## 9. Errors

| Where | Code | Says |
|---|---|---|
| submit | `attachments-need-actor` | add `--actor` |
| submit | `attachment-invalid` | path and reason (missing, not a file, unreadable, name, over 10 MiB, over 10 files) |
| submit | `attachments-too-large` | total bytes, limit, `attachmentStoreMaxBytes` and file path |
| submit | `attachment-store-full` | pinned bytes, the queues holding them; `skip`, `retry` or raise the setting |
| submit | `attachments-unsupported` | the unproven machines; update, wake, revoke or `leftAside` (section 12) |
| queue (block) | `attachments` -> outcome `actor-blocked` | files, machines asked and their answers; fix: wake a holder, update it, raise the cap, or `skip` |
| outcome | `attachment-lost` (new in `OUTCOME_CODES`) | names, sizes, "no machine holds it any more"; fix: send the message again with the file |

A receiver whose cap is below the message total blocks (`attachments`) until raised or skipped. Audit: `attachment-fetched`, `attachment-served`, `attachment-rejected`, `attachment-lost`, `attachment-purged` with sha256, size and, where there is one, the peer (the fetch frames carry no message id); never names or content.

## 10. Security

| Point | Rule |
|---|---|
| Who may fetch | any registered, non-revoked machine: every node applies every command (D-LOG-5), so each is a recipient |
| Path traversal | no name ever becomes a path: store paths are built from a validated sha256 only; names are data, validated at submit and at apply |
| Integrity | size and sha256 from the signed body, checked at fetch and before each delivery |
| Disk filling | per-file and per-message limits, store cap, nothing fetched without an allowed message, declared size enforced while writing |
| Local submit by path | the daemon reads any file of its own user; same trust as `health_token` (already that user) |
| Content | never executed, never logged; no sealing beyond the mTLS channel and file permissions |

## 11. Threats

`threat-model.md`, T-181 to T-188 (T-173 to T-180 are proposed by `carriers.md` / `policy-deltas-candidate.md`).

## 12. Compatibility

| Older machine | Behaviour |
|---|---|
| Receiver before build 707 | refuses the body (`unknown field "attachments"`): failed, never replayed, divergent until `--acknowledge`. The sender refuses the submit (below) |
| Receiver build 707 (partial release) | accepts the message and would deliver it to the actor without files. The sender refuses the submit (below) |
| Sender daemon | CLI/SDK refuse before submit (`blobStatus`) |
| Holder | `blob-get` answered `unknown-message`: not an "absent"; block reason says `machine cli update` |
| Peer not sending `done` | its files are kept until age or size |
| Voter, carrier | unchanged |
| Existing actor | ignores the new `attachments` field of the line: it must be updated to read it |
| `log-settings.json` with the new keys | rejected by an older build (strict fields): remove them before downgrading |

### Sender refusal (`attachments-unsupported`)

| Point | Rule |
|---|---|
| Proof | `attachments: 1` on `log-fetch` and `log-entries` (older builds ignore it). `done` is no proof: build 707 sends it |
| Record | `log/attachment-support.json`, per peer, latest message wins (a downgrade removes it); a sleeping peer keeps its last value |
| Targets | the machines of this machine's log: registered, non-revoked, not in `leftAside` |
| At submit with files | unproven targets are asked for a catch-up once (never woken); any still unproven refuses, before a file is copied |
| Never updatable | `machine admin revoke`, or `leftAside` on the sender; a left-aside machine that later fetches the log still fails on the message |
| Not covered | a sender daemon of build 708 does not check; a machine registered on a peer but not on the sender is not a target |

## 13. Chosen by default (not decided by the user)

1. Actor messages only.
2. 10 files and 10 MiB per file are constants, not settings; MB means MiB.
3. Local messages pin their files against age and size; the cap still holds (refuse or wait).
4. Lost rule of section 5.
5. A lost message marks the machine divergent, like any failed command.
6. `done` piggybacked on log catch-up; no new log topic.
7. Settings in `log-settings.json`, no CLI setter.
8. The actor gets the store path (no per-message copy, no original file name on disk).
9. Fetch never wakes a machine.
10. Peers are checked before a send (section 12, asked by the user 2026-12-31). No force flag.
11. No web page view.
12. Left-aside machines still hold back the purge.
