# Audit journal retention (90 days) and usage stats

**Status:** A1-A7 built 2026-12-24 (see 1.6); A8, A9 NOT built; the sweep is untested on a real daemon (A9). `file:line` is the working tree of 2026-12-24 (paths under `packages/`). `[I]` = inferred from code read, `[?]` = not verified. Supersedes ROT-6 and Q1 of `audit-rotation.md` and D2b of `audit-rotation-open-points.md`.

## 0. Decision of the user (2026-12-24, via the coordinator)

The AUDIT JOURNAL and the USAGE STATS are two different uses. Stats stay very light in storage. The audit journal is cleaned automatically after 90 days. So the daemon may delete audit archives older than 90 days by itself, sealing `audit-pruned` first as the CLI does. No stop-the-daemon requirement for this path.

Consequence: anything the product shows that must outlive 90 days cannot be derived from the journal. Section 3 moves the one such consumer out.

## 1. Mechanism: the daemon prunes archives

### 1.1 Facts (code)

| Fact | Code |
|---|---|
| The daemon owns ONE long-lived `FileAuditLog` holding `prev`/`seq` in memory; its writes take no file lock | `daemonEntry.ts:211`, `stores.ts:98-99`, `stores.ts:254-262` |
| Out-of-daemon writers build a fresh `FileAuditLog` per line under `withFileLock`; commands send a report to the daemon when it runs and append under the lock only when none runs | `adminPolicyAudit.ts:6-9`, `adminPolicyAudit.ts:54`, `commands.ts:416-419` |
| `applyAuditPrune` builds a NEW `FileAuditLog` (a second chain head) and holds `<file>.lock`, which the daemon never takes: unusable inside a running daemon | `auditAdmin.ts:41-42`, `stores.ts:259` |
| `writeSeal` appends a chained entry from the writer's own head | `stores.ts:277-283` |
| Archive name carries `seq` only, no date; the archive's age is the `ts` of its last entry (already read by prune) | `auditSegments.ts:36-41`, `auditAdmin.ts:19`, `auditStore.ts:139-140` |
| `planPrune` deletes the oldest contiguous prefix by `firstSeq`, refuses `keep < 1`, builds ONE `audit-pruned` seal for the range, files = archive then sidecar | `auditSegments.ts:447-483` |
| A rerun after a crash finds its own seal (same `lastSeq` and `lastHash`) and only deletes | `auditAdmin.ts:43-51` |
| Opening needs the newest archive: with no archive and an active file starting above entry 1 it refuses; with an empty active file the head comes from the newest archive | `stores.ts:164-166`, `stores.ts:176-179`, `stores.ts:192-209` |
| A rotation happens only above 4 MiB (`AUDIT_SEGMENT_MAX_BYTES`), so a quiet machine may never have an archive (215 entries in the life of this one) | `auditSegments.ts:8`, `audit-rotation.md` section 1 |
| `listArchives` ignores `.meta.json` and `migration.json`; a sidecar without its archive is silently ignored | `auditStore.ts:47-63` |
| Readers list the archives once, then open each lazily: a file deleted in between is an ENOENT surfaced as an error | `activityLogs.ts:297-301`, `activityLogs.ts:312-334`, `auditStore.ts:390`, `cliAudit.ts:66-69` |
| `verify` accepts a head gap only when a CHAIN of `audit-pruned` seals reaches entry 1 | `auditSegments.ts:391-404` |
| `prune` and `migrate` of the CLI refuse while the daemon runs | `cliAudit.ts:21-26`, `cliAudit.ts:113`, `cliAudit.ts:162` |

### 1.2 Defect to fix BEFORE enabling (found while reading)

`verifyAuditSegments` walks the seals backwards until `firstSeq` is 0 (`auditSegments.ts:393-397`). With a prune every day, the older seals live in archives that were themselves pruned: the walk ends with no seal and `verify` prints the false warning "no audit-pruned entry says why ... deleted by hand". Fix: one seal with `lastSeq = head.firstSeq - 1` and `lastHash = head.firstPrev` is enough; an earlier gap before that seal is said as `[info]` (older prunes, their seals aged out), not as a warning. [I: the walk only looks at seals of the retained segments, `r.seals` at `auditSegments.ts:359`.]

### 1.3 Technical decisions

| # | Decision | Reason |
|---|---|---|
| D-7-2 | The daemon prunes archives whose newest entry is older than 90 days (`AUDIT_RETENTION_DAYS = 90`, constant, like ROT-1/ROT-4). Supersedes ROT-6 "the daemon NEVER deletes"; the 20-archive warning stays for the case the sweep cannot delete | user decision, section 0 |
| D-7-3 | The sweep is a method of the daemon's own `FileAuditLog` (`pruneOlderThan(cutoffMs, via)`): seal with `writeSeal` from the live head, then delete. Never `applyAuditPrune` in the daemon (second head forks the chain). Node is single-threaded and the fs calls are sync, so no append interleaves with the sweep | `auditAdmin.ts:42`, `stores.ts:277` |
| D-7-4 | Age = `ts` of the last entry of the archive (`parseEdge`), never the mtime and never the name. An archive whose last entry has no readable `ts` is NOT deleted and is a loud `[warn]` | name has no date (`auditSegments.ts:36`); a copy or restore changes the mtime |
| D-7-5 | The set is the oldest contiguous prefix of archives older than the cutoff, one seal for the range (`planPrune` unchanged, `via: 'daemon'`). The NEWEST archive is never deleted, and neither is the active file | opening needs the newest archive (`stores.ts:176-179`, `stores.ts:192-209`); a prefix keeps the chain verifiable (`auditSegments.ts:456-462`) |
| D-7-6 | When: at daemon start (after the stats catch-up of 3.3, so no unreplayed entry is deleted), after a rotation, and at most once per 24 h from the write path (compare `now` with `lastSweepAt` after the line is appended; no timer, no new job). A failure of the sweep NEVER fails the request (it runs after the append, in try/catch): it is a `[warn]` in the daemon log, once per cause per day | "no audit, no execution" concerns the line, not the cleanup (`peerService.ts:1706-1723`); the carriers rule has no periodic job (`2026-12-24_carriers-contact-triggers.md`) |
| D-7-7 | Crash between seal and delete: the next sweep scans the seals of the active file (a few lines) and finishes the deletion of every archive whose range is inside a sealed `audit-pruned` range, without a second seal; the plan is recomputed otherwise. Same idempotence rule as `auditAdmin.ts:43-51` extended to "any seal covering the archive" | the set of old archives can grow between the crash and the next sweep; a second, larger seal is allowed but must not be needed to finish the first. [?] a seal that rotated into an archive before the retry is not found: the retry then writes a new seal over the same range, harmless |
| D-7-8 | Concurrent `machine audit` CLI: `verify` is read-only and may meet a vanished archive: re-list once on ENOENT, say "archive pruned during the read", never fail. `prune` and `migrate` keep the daemon guard (D-7-1); with auto prune a manual `prune` is only a way to shrink below 90 days. The guard check is a read of the daemon state, a start right after it is a pre-existing window, not made worse [?] | `cliAudit.ts:113`, `cliAudit.ts:66-69` |
| D-7-9 | Readers (Activity lazy chain, Requests, Allowed, `deliveryConfirmed`, `--follow`): an ENOENT on an archive that is no longer in a fresh listing is the end of history, not an error. Today it is `audit-log-unreadable` | `activityLogs.ts:330-333`, `policyRecord.ts:99-101` |
| D-7-10 | Windows: `unlinkSync` can fail (EBUSY, EPERM: antivirus, indexer, an open reader) [?: whether Node's open uses FILE_SHARE_DELETE was not verified]. Each file is deleted in its own try/catch: the seal is already written, the file stays, the next sweep retries; the failure is a `[warn]` naming the file and the cause, and `machine status` says "N archive(s) past retention could not be deleted". Order stays archive then sidecar; an orphan sidecar is removed by the next sweep | partial delete is safe because the seal exists first (`auditSegments.ts:441-442`) |
| D-7-11 | Clock guard (revised by Q-R1): no sweep when `now` is earlier (no tolerance) than the newest `ts` of the log or of any archive: `[warn]`, retry later. A clock set far forward cannot be detected without a trusted time: residual, accepted (Q-R1) and made visible by D-7-16. The seal records `oldestTs`, `newestTs`, `via`, so the loss is visible | `auditSegments.ts:471-479` |
| D-7-12 | `wake-audit.log` (same class, own folder `wake-audit-archive/`): same rule, but its writers are fresh instances under `<file>.lock` (`wakeAudit.ts:15-18`), so its sweep runs under `withFileLock(wakeFile)` with a fresh `FileAuditLog`, never on the daemon's instance. Product answer in Q-A3 | the daemon holds no head of that file |
| D-7-13 | Never deleted by any sweep: the active file, the newest archive, the chain head, every `audit-rotated`/`audit-pruned`/`audit-migrated` seal still in a retained segment, `migration.json`, the stats store of section 3 | seals are chained entries inside segments; they leave only with their segment |
| D-7-14 | New notice: every sweep that deletes says it in the daemon log (`audit: pruned N archives (#a..#b, oldest ts .. newest ts), recorded in entry #n`). Rotation notice `(nothing is deleted)` at `stores.ts:272` becomes `(archives older than 90 days are deleted by the daemon)` | never silent (P-2) |

### 1.3b Decisions recorded while building A1-A4 and A2

| # | Decision | Reason |
|---|---|---|
| D-7-15 | `verifyAuditSegments` returns `infos` next to `warnings`. One `audit-pruned` seal that ends at the head (`lastSeq = head.firstSeq - 1`, `lastHash = head.firstPrev`) is enough; the walk back stops at the first missing older seal and says `[info]` `older-prunes-aged-out`. `machine audit verify` prints infos as `[info]` lines | fixes 1.2: a daily prune ages the older seals out |
| D-7-16 | "Usual" sweep = at most `AUDIT_USUAL_SWEEP_ARCHIVES = 2` archives and `AUDIT_USUAL_SWEEP_SPAN_DAYS = 7` days of history (first `oldestTs` to last `newestTs`). More: `planAgePrune` returns `unusual`, a text for the daemon `[warn]` naming the folder, the range, the clock hint and `machine log --all`. The plan is still applied (Q-S2 and a long stop are legitimate); the warn is the alarm. Both constants are guesses, [?] not measured | Q-R1 |
| D-7-17 | `planAgePrune(archives, { nowMs, newestEntryMs, days, archiveDir, via })` in `auditSegments.ts`: oldest contiguous prefix with `newestTs < now - days` (exactly 90 days is kept), newest archive never a candidate, unreadable `newestTs` stops the run and warns with its path, a gap between the run and the next archive (or inside the run) deletes NOTHING and warns (restore it, `machine audit verify`). Returns `warnings`, `unusual`, `seal` (`via` given), `files` | D-7-4, D-7-5, D-7-11 |
| D-7-18 | An archive that vanishes after listing: Activity, totals and `auditLinesNewestFirst` already ended the history (ENOENT at open); totals now skip a vanished archive instead of the false "sidecar missing, recounted" note; `listArchives` skips a file deleted between readdir and stat; `verifyAuditFiles` skips it and says an `[info]` "pruned during the read" (no re-list needed: skipping the vanished prefix equals a re-list; a vanished archive in the MIDDLE still shows as a junction gap). Any other read error throws a message naming the file | D-7-8, D-7-9 |
| D-7-19 | Stats store `last-use.json` (`lastUseStore.ts`, pure part `machine-core/src/lastUse.ts`): key `lastUseKey` as in 3.2; `throughSeq` `-1` for an empty journal; opening = read, catch up from `throughSeq` (archives wholly below it are not read), flush now; rebuild when the file is missing (first start, [warn] only when the journal has entries), corrupt, another version, or its `throughSeq` is ahead of the journal head. Every rebuild says path, count, whether `incompleteBefore` was set, and "no use is lost". Flush: on record when 60 s passed, else an unref'd timer, and at shutdown; a failed write warns once per cause and keeps the data in memory. Cap 2000 keys and 400 days drop the oldest key and set `incompleteBefore` to its time (the page then says "no use known since", never "never") | spec 3.3, 3.4 |
| D-7-20 | The daemon opens the store after the audit log and records through a sink wrapped around the audit log given to the peer service: on an `accepted` line it calls `recordAccepted(entry, audit.lastSeq())` after the append succeeded. An open failure is a `[warn]`, the daemon starts without stats | display data, 3.3 |
| D-7-21 | The Allowed answer reads `last-use.json` from disk (up to 60 s behind the daemon memory) with `lookupLastUses`; candidate sources of the default list = the uuids of this machine and the directory. Missing or unreadable file: a warning with path and fix, no date shown. `lastUse` keeps `scanned: 0, damaged: 0` for the module and gains `since` | 3.5; the module is not updated yet |
| D-7-22 | KNOWN LIMIT of the hashed key: a use by a peer that is in neither the directory nor an own list is not attributed to a default entry (the journal reader attributed it); a typed template equal to an exact command text of the same shell shares one key | hashing cannot be enumerated; both [?] rare |

### 1.4 Hard limit of the mechanism

The 90 days apply to ARCHIVES. The active segment (up to 4 MiB, about 10,000 entries) and the newest archive are never deleted, so on a quiet machine entries stay far beyond 90 days (no rotation, no archive, nothing to delete). Making the 90 days strict needs an age-based rotation (cut the active file when its first entry is older than N days) AND a way to open a log whose head is a sealed gap, which `stores.ts:176-179` refuses today. See Q-A1.

### 1.5 Work packages (build order, TDD, each test first)

Built: A1-A7 (1.6). Not built: A8 (wording), A9 (real-daemon check).

| WP | Content | Tests first |
|---|---|---|
| A1 | Fix 1.2: `verifyAuditSegments` accepts the single covering seal, `[info]` for an older gap | core: 3 seals, the two oldest absent: no warning; no covering seal: still the warning; seal with wrong `lastHash`: warning |
| A2 | Stats store of section 3 (store, record at accept, migration, replay watermark) and the Allowed page reading it | section 3.6 |
| A3 | Reader tolerance (D-7-8, D-7-9): vanished archive = end of history; `verify` re-lists once | Activity, Requests, Allowed, `verify`, `deliveryConfirmed`: archive removed between list and read |
| A4 | Pure `planAgePrune(candidates, nowMs, days)` in `machine-core` next to `planPrune`: contiguous prefix, newest archive excluded, unreadable `ts` = not deleted + warning, clock-back guard | boundary at exactly 90 days, one archive only, two archives both old (keeps newest), gap in contiguity, `ts` unknown |
| A5 | `FileAuditLog.pruneOlderThan`: seal from the live head, per-file delete in try/catch, finish-from-existing-seal (D-7-7), orphan sidecar removal | crash hook `afterSeal` (reuse `auditAdmin.ts:30`): reopen then sweep finishes without a second seal; delete fails on one file (fake): seal present, `[warn]`, retry succeeds; chain verifies after; head unchanged for the next `write` |
| A6 | Triggers (start, after rotation, 24 h check in `write`, injected clock), notice text, `machine status` line "past retention", the `stores.ts:272` text | no sweep inside 24 h; sweep failure does not throw out of `write`; `write` still appends when the sweep throws |
| A7 | Same for `wake-audit.log` under its lock (D-7-12) if Q-A3 says yes | fresh instance under lock, daemon not involved |
| A8 | Wording and help: `cliHelp.ts:549`, `cliHelpTopics.ts:255`, `auditSegments.ts:411`, page strings (section 4) | existing `cliAuditText.test.ts` pins updated, no `never deletes` left |
| A9 | Real-daemon check: a daemon with an archive fixture older than 90 days (no load, generated small fixture), `machine audit verify`, `machine log` | manual, listed in the commit as not run until done |

### 1.6 Built state

| WP | State | Tests |
|---|---|---|
| A1 | built (D-7-15) | `auditSegments.test.ts` |
| A3 | built (D-7-18) | `auditVanish.test.ts` (the `deliveryConfirmed` case could not be tested, see the defect below) |
| A4 | built, with the guards of Q-R1 (D-7-16, D-7-17) | `auditAgePrune.test.ts` |
| A2 | built: core fold and lookup, store, daemon wiring, Allowed reader (D-7-19..22) | `lastUse.test.ts`, `lastUseStore.test.ts`, `allowedCommand.test.ts` |
| A5 | built: `FileAuditLog.pruneOlderThan` (seal, then delete oldest first, a failed delete stops the run, finish from a sealed range, orphan sidecars, `statsThroughSeq` guard, unusual plan refused unless `allowUnusual`) | `auditSweep.test.ts` |
| A6 | built: `retention` option (rotation, 24 h in `write`, `sweepAtStart`), warn once per text per day, rotation notice, `machine status` line + `auditLog.pastRetention`, daemon wiring | `auditRetention.test.ts`, `daemonRetention.test.ts`, `auditStatus.test.ts` |
| A7 | built: `sweepWakeAudit` under `<file>.lock`, run from the daemon after each audit sweep | `wakeRetention.test.ts` |
| A8, A9 | NOT built | |

Defect fixed 2026-12-24 (`auditEntryOf` in `policyRecord.ts`, `deliveryConfirmed.test.ts` uses real chained lines; the `policyRecord.test.ts` fixture too): `deliveryConfirmed` parsed a whole chained line as the entry, so on a real audit log (lines `{seq,prev,entry,hash}`) it never found an `admin-policy-signed` line; its test wrote an unchained line.

## 2. Decided 2026-12-24 (coordinator)

| # | Decision |
|---|---|
| D4 | The seal names `audit-rotated`, `audit-pruned`, `audit-migrated` and the archive pattern are frozen as is (section 5) |
| Q-A1 | Retention is per ARCHIVE, stated in the help text ("archives older than 90 days"); the active file and the newest archive are never deleted (1.4) |
| Q-A2 | About 90 days of history in Activity, `machine log` and `machine requests` is intended |
| Q-A3 | Same 90 days for `wake-audit.log` (WP A7) |
| Q-R1 | The far-forward clock risk is accepted, with the guards of D-7-11 (revised) and D-7-16: never delete when the clock is earlier than the newest entry, one contiguous prefix per sweep, a `[warn]` when a sweep removes more than usual |
| Q-S1 | Last use only, no count |
| Q-S2 | A daemon prunes at its next start whatever the stop duration; the [warn] of D-7-16 says so |

## 3. Usage stats: their own small permanent store

### 3.1 Consumers of the journal today (grep, 2026-12-24)

| Consumer | Reads | Needs more than 90 days? | Code |
|---|---|---|---|
| Allowed page, "last used" of each entry (and `lastUse` in the answer) | newest-first scan, bounded 400,000 lines, `complete=false` after a prune (`historyPruned`) | YES: "never" would be wrong after a prune | `allowedAnswer.ts:116-128`, `allowedUse.ts:22-67`, `auditStore.ts:66-69`, `app-module-machine/src/backend/allowed.ts:113-129` |
| Activity page and `machine log` (list, totals) | lazy chain, sidecars | no: history by nature (Q-A2) | `activityLogs.ts:297-366` |
| `machine requests`, Requests page, peer `requests-list` (pending refusals) | 30 day window | no | `audit-rotation.md` section 5 |
| `machine log --follow` | tail | no | `cliFollow.ts` |
| Idle-suspend root script | `tail -n 2000` of the active file | no (active file never pruned) | `idleSuspend.ts:28` |
| `deliveryConfirmed` (reads `admin-policy-signed` lines) | newest-first, only for the legacy migration of a record that has no `confirmed` mark | edge: a legacy record older than 90 days answers "not confirmed" (the safe side). [?] not tested | `policyRecord.ts:81-103`, `policyRecord.ts:105-119` |

Other counters already live outside the journal: `usage.json` counts calls per entry for limits (`stores.ts:40-72`, written at `peerService.ts:1726`). It is NOT the place for last use: its key includes the limits and renewals (`policy.ts:533-539`), so a renewal would reset the last use, while the Allowed page attributes by shell and text only ("a command allowed by an older policy and still allowed now counts", `allowedUse.ts:4-7`); deleting it is the documented way to reset counters (`typed-parameters.md:121`).

### 3.2 Data

One file `<configDir>/last-use.json`, 0600, atomic write (`writeFileAtomic`, `stores.ts:70`):

```
{ v: 1, throughSeq: <seq of the last journal entry already folded in>,
  incompleteBefore: <ISO ts> | null,
  uses: { "<sha256 hex of source NUL shell NUL text>": <lastUsedAt epoch seconds>, ... } }
```

- Key = the tuple the current reader already matches on: `source` (the peer uuid), `shell`, and `template` when present else `command` (`allowedUse.ts:47-56`). The reader hashes the same tuple per list entry using the same attribution rule as today (own list of that peer, else default): no change of what the page shows, and no policy position (index) is stored, so edits of the list do not move uses.
- Only the LAST time: no count (Q-S1). Hashing bounds the line size and keeps command text out of a second file.
- `throughSeq` is the replay watermark (3.3). `incompleteBefore` is set only by a migration whose journal no longer starts at entry 1 (`historyPruned`), and tells the page "no use known since <date>" instead of "never".

### 3.3 Write, replay, recovery

| Event | Rule |
|---|---|
| An `accepted` line is written | in memory update of the key, marked dirty; flushed at most every 60 s, at shutdown and before each audit sweep. A failed flush is a `[warn]`, never a refusal of the command (unlike `usage.record`, which refuses, `peerService.ts:1726-1731`: that one gates a limit; this one is display data) |
| Daemon start | read the file; replay the journal entries with `seq > throughSeq` (active file and archives, oldest first, the same parse as `lastAcceptedUses`), then set `throughSeq`. A crash loses at most 60 s of memory, replay restores it from the journal |
| First start (no file) | migration: replay the WHOLE retained journal; `incompleteBefore` = the first entry's `ts` when the oldest retained segment starts above entry 1, else null |
| File corrupt or unknown version | it is DERIVED data: rebuild from the journal with a loud `[warn]` (cause, fix, what was rebuilt, `incompleteBefore` set when history is gone). Never the silent fallback of "never used" |
| Audit sweep (1.3) | runs only after the stats catch-up of the same start and only deletes archives with `lastSeq <= throughSeq` (guard, so a pruned entry is always already folded in) |

### 3.4 Size bound

At most 2,000 keys (about 130 bytes each, about 260 KB): when exceeded the key with the oldest `lastUsedAt` is dropped with a `[warn]` once per day. [I: keys are bounded in practice by the number of distinct allowed (peer, shell, command or template) tuples; an exact command is a fixed policy string and a typed entry a template, so growth follows the policy history, not the traffic. Not measured.] A key not seen for 400 days is dropped at the flush (Q-S3 if the user wants another age).

### 3.5 Changes outside the store

| Place | Change |
|---|---|
| `allowedAnswer.ts:116-128` | read the store instead of `auditLinesNewestFirst`; `lastUse` becomes `{ complete, since }` (`scanned`, `damaged` leave) |
| `app-module-machine/src/backend/allowed.ts:41-48,109-129,206-208` | new texts: date, "never" (store complete), "no use known since <date>" (`incompleteBefore`); remove "not in the last N lines" |
| `dsl-lib-machine` `AllowedList`, `allowedDetail.ts:27`, `allowedColumns.tsx:56-61` | field shape unchanged (`lastUsedAt`, `lastUsedText`, `lastUsedNote`): no change expected beyond the strings and tests (`AllowedList.test.tsx`, `allowedRoutes.test.ts:155-188`) |
| `historyPruned` (`auditStore.ts:66-69`) | stays for `machine audit verify`; leaves the Allowed path |
| `machine-core/src/allowedUse.ts` | keep the pure attribution; add a fold function over lines (shared by the replay) and a lookup over the store |

### 3.6 Tests (first)

1. Core: `foldAcceptedUses(lines)` keeps the newest `ts` per tuple, ignores non-`accepted` lines, damaged lines counted, a forged `accepted` text inside a command is not an event (existing fixtures of `idleSuspendGoldenSupport.ts:416`).
2. Core: the lookup gives the same answers as `lastAcceptedUses` on the same journal (property: both over generated journals, own-peer list wins over default).
3. CLI store: atomic write, 0600, cap of 2,000 keys with the oldest dropped and the warning, flush debounce (injected clock), corrupt file rebuilt with a message, unknown `v` rebuilt.
4. Replay: file behind the journal by N entries is caught up; a crash simulated between the audit line and the flush loses nothing after restart.
5. Migration: no file + journal 0..N: complete; no file + journal pruned: `incompleteBefore` set; a second start does not replay what is folded.
6. Guard: a sweep never deletes an archive above `throughSeq` (stats behind), says why.
7. The Allowed page after a prune and an archive deletion: the date survives (the point of this section), a never-used entry says "never" only when complete.
8. The 'accepted' path: a flush failure does not refuse the command and is warned once.

## 4. Wording: tamper-EVIDENT, not "infalsifiable"

What the chain gives: `hash = sha256(domain, prev, seq, entry)` with NO key and NO signature (`audit.ts:4-17`). It shows an edit of a line, a deletion or reorder in the middle, a swapped or cut segment, as long as the lines after the edit still carry the old hashes. It does NOT show: a tail cut (T-27, not built); a same-user process that edits a line and recomputes every hash after it (no secret protects the chain); a deletion of the oldest history (a suffix of a chain is a valid chain: only the `audit-pruned` seal says so, and a seal is not signed either).

Sentence to use in specs and help: "The audit log is hash-chained: it shows an accidental or careless edit, a gap or a swapped file. It is not signed: someone who can write the file can rewrite it consistently, and a cut at its end shows nothing (T-27)."

Hits found and the correction (spec files corrected in this step; the others only listed, for the owner of that file):

| Where | Now | Corrected |
|---|---|---|
| `threat-model.md` T-27 | "Hash chain detects edits" | corrected in this step |
| `threat-model.md` T-07 | "log refuses to open when tampered" | corrected: "when its chain does not verify" |
| `threat-model.md` T-81 (a)(b)(f) | "an edit ... breaks a junction"; "nothing deletes" | corrected, row (g) added |
| `audit-rotation.md` ROT-5 row | "every deletion are tamper-evident" | corrected |
| `audit-rotation.md` section 5 unfiltered total | "Archives are immutable" | corrected: "are never rewritten by the program" |
| `admin-ui.md:398` | "its archives are never deleted" | corrected: "archives older than 90 days are deleted by the daemon" |
| `audit-rotation.md` section 7, ROT-6 | "the daemon NEVER deletes" | marked superseded by this file |
| `packages/machine-core/src/audit.ts:4-5` comment | "so an edited, deleted or reordered line is detected" | "so an edit, a deletion or a reorder that leaves the later lines unchanged is detected; the chain has no key: a rewrite of every later hash is not" (LISTED, not edited) |
| `packages/machine-cli/src/daemonEntry.ts:209` comment | "refuses to open when it was tampered with" | "refuses to open when its chain does not verify" (LISTED) |
| `packages/machine-core/src/audit.ts:50` and `auditSegments.ts:139` messages | "the log was edited" | "the log was edited or damaged" (like `audit.ts:38,41`) (LISTED) |
| `packages/machine-cli/src/cliHelp.ts:549`, `cliHelpTopics.ts:255`, `auditSegments.ts:411` | "The daemon never deletes a segment" / "The daemon itself never deletes" | true until A5; then "The daemon deletes archives older than 90 days after recording it" (LISTED, WP A8) |
| `packages/machine-cli/src/stores.ts:272` | "(nothing is deleted)" | WP A6 (LISTED) |
| `packages/dsl-lib-machine/src/lib/clearedHistory.ts:1` | "its archives are never deleted" | "archives older than 90 days are deleted by the daemon" (LISTED) |
| `packages/machine-core/src/activity.ts:402`, `packages/machine-cli/src/activityLogs.ts:6` comments | "the audit log never rotates" | stale since the rotation (LISTED) |
| `packages/machine-cli/src/cliActivity.ts:146`, `cliFollow.ts:229` | "[UNVERIFIED] ... cannot be trusted" | accurate for a broken chain; a verified chain must never be called "trusted" or "proven" in a sentence next to it (LISTED, no change) |

Not hits (checked): the words "unforgeable" in `admin-ui.md:28,62`, `document.ts:134`, `pairSecret.ts:6`, `replication-algorithm.md:7` are about Ed25519 signatures, correct; "immutable" for policy generations (`policyGenerations.ts:6`) is about files published by an exclusive hard link. `README.md:13,184,398,462-463` say "hash-chained" only: accurate. No page string says tamper-proof, infalsifiable, unforgeable or unalterable for the audit log (grep of `dsl-lib-machine` and `app-module-machine`).

## 5. D4: freeze of the seal names and the archive pattern

Decided 2026-12-24: freeze as is (section 2). Reason: `audit-rotated`, `audit-pruned`, `audit-migrated` and `audit.<10 digits>-<10 digits>.log` are written by built code (`stores.ts:248`, `stores.ts:271`, `auditAdmin.ts:51` via `auditSegments.ts:471`, `auditSegments.ts:36`), and the daemon deleting by itself makes `audit-pruned` a name read on every machine for years. Renaming is cheap only before a build that writes them is released. Whether such a build was published is not verifiable from the tree [?]: the coordinator or the user must say it. If it was not published the freeze is still a choice of the owner, not a technical need; recommendation unchanged: freeze. No new name is needed by this spec: the sweep reuses `audit-pruned` with `via: 'daemon'`.

## 6. Not verified

- Nothing was run. No daemon, no Windows file-lock behaviour, no test.
- Whether any process outside the daemon writes the audit log while the daemon runs (the design says it sends a report, `adminPolicyAudit.ts:6-9`; the choice of path at each call site was read for two of them only).
- That `accepted` (`peerService.ts:1711`) is the only writer of that event, and that held requests allowed later pass through it [I].
- Cost of the daily check and of the seal scan (D-7-7) on a big active file: not measured (no load allowed).
- The key count of 3.4 in real use.
