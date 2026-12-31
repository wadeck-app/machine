# Plan: attachments on distributed messages (MACH-347)

Spec: `.claude/specs/2026-11-13_machine-network/attachments.md` (section numbers below). TDD (P-7): each listed test is written and seen failing first. Each WP ends with `npm test` and `npm run typecheck` green.

**Not usable before WP7.** WP1 to WP5 ship no user-visible surface: nothing can send an attachment until WP6. Do not publish WP6 without WP7.

## WP1. Core rules (pure)

Files: `packages/machine-core/src/attachments.ts` (new: descriptor validation, limits, `filesDone`, `purgePlan`, `lostVerdict`), `index.ts`.
Tests first (`attachments.test.ts`): bad names (separators, `..`, control, 256 bytes, case duplicates), bad hash, 11 files, over 10 MiB; `filesDone` with empty, blocked and later queued messages; purge: all done, one peer unknown, age, size oldest first, pinned never, orphan after 1 h; pinned over cap reports no room; lost: all absent, one unreachable and young, old with one absent, old with none reachable, older-build answer.
After: every decision is a tested function.

## WP2. Store and settings

Files: `machine-cli/src/blobs/blobStore.ts` (new: ingest from path, part write and verify, index, sweep), `log/logSettings.ts`.
Tests first: ingest copies and hashes (source removed after), symlink to directory and non-regular refused, part resume, wrong hash deletes, overflow of declared size refused, corrupt `index.json` names the file, modes, two new settings defaults and ranges.
After: files can be stored and purged locally.

## WP3. Serve and fetch

Files: `machine-core/src/attachmentWire.ts` (frames), `machine-cli/src/peerService.ts`, `blobs/blobFetch.ts` (new), `commands.ts` / `daemonEntry.ts` wiring.
Tests first: unknown or revoked peer refused; hash not in index -> `blob-absent`; traversal string as sha256 refused; chunk size under the frame cap over a real loopback channel with a 10 MiB file; rate limit; client resumes, rejects altered bytes and tries the next holder; `unknown-message` reported as older build.
After: one daemon can copy a file from another.

## WP4. Log body, apply, `done`

Files: `log/cmdApplier.ts` (accept and validate `attachments`, record refs, refuse without actor), `machine-core/src/actorQueue.ts` (`ActorMessage.attachments`), `log/logService.ts` (`done` in `log-fetch` / `log-entries`), `log/logStores.ts` (`files-done.json`), sweep wiring.
Tests first: body with invalid descriptor fails the command; refs recorded; `done` exchanged in `logTestCluster`; a peer without `done` blocks the purge; purge after all nodes end; sleeper then wake; revoked machine stops counting.
After: purge works across a cluster.

## WP5. Actor delivery

Files: `machine-core/src/actorQueue.ts` (gate code `attachments`, event `lost`), `actorProtocol.ts` (line field), `awaitOutcomeWire.ts` (`attachment-lost`), `log/actorDaemon.ts`, `log/actorHost.ts`.
Tests first: head not delivered before all files present and verified; no event during a fetch; prefetch only for allowed messages and consumes no call count; block then auto-recovery on peer contact; `skip` of a blocked head; lost removes the head, next message delivered, outcome failed, machine divergent, origin's await gets the code; restart during a fetch resumes; altered stored file re-fetched.
After: an injected log message with attachments reaches the actor with paths.

## WP6. Send surface

Files: `log/distributeCommands.ts` (ingest, `blobStatus`), `log/distributeProtocol.ts` (1.1.0), `cliDistribute.ts`, `cliHelp.ts` / `cliHelpTopics.ts`, `machine-distribute-client/src/{protocol,machine,errors,index}.ts`, `contract/distribute-protocol-1.json`.
Tests first: each error of spec section 9 submits nothing; older daemon without `blobStatus` -> nothing submitted (CLI and SDK); relative SDK path resolved; contract test; `parity.test.ts`.
After: end-to-end send, two daemons (`e2e` test with a real actor child).

## WP7. Visibility and documents

Files: `statusScreen.ts`, `cliDistribute.ts` (status), audit lines; `threat-model.md` (T-181 to T-188), `docs/tool-integration-rules.md` (Actors: attachments, copy before `done`), `docs/distribute-protocol.md`, SDK `README.md` and `docs/reference.md`, `docs/troubleshooting.md`, spec status, `ordered-log.md` O-5.
Tests first: `machine status` shows usage, waiting and lost with cause and fix; machine without attachments shows one quiet line or none.
After: feature complete.

## WP8. Real run (DEL-3, user's approval before touching the machines)

All machines updated first. Cases: 1 MB and 10 MiB file to awake peers; a sleeper woken later receives it; a sleeper after forced purge (low `attachmentStoreMaxBytes`) reports lost and its queue continues; origin asleep before a peer fetched.

## Elsewhere, to decide with the user

- `machine status` shows neither the divergent marker nor blocked actor queues today: add them in WP7 too?
- The task tool actor must read `attachments` and copy the files (request to task-owner).
- `app-module-machine` parity: no attachment view planned.
