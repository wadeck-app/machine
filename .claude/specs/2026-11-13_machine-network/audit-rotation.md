# Audit log rotation compatible with the hash chain

**Status:** v0.1, 2026-12-05, SPEC ONLY (todo #99, decision 129). Nothing is built. Facts are read from code at commit `f8f2499` (paths under `packages/`); `file:line` cites that tree. Nothing was run, no benchmark (no load on the user's machine): every cost below is a code path, not a measurement. Section 9 lists what was not grounded.
**Build status (2026-12-05):** stage 1 (pure functions, `machine-core/src/auditSegments.ts`) and stage 2 (files) are built, stage 2 PARTIAL.
Built: rotation in `FileAuditLog.write` (6 crash-safe steps, `audit-rotated` seal, sidecars, `wake-audit-archive/` by the same class), open with junction checks and warnings, automatic migration with `migration.json`, `machine audit verify|prune|migrate`, the readers (Requests view over the 30 day window with `--all-segments`, Activity lines and totals, Allowed last use). Code: `machine-cli/src/auditStore.ts`, `auditAdmin.ts`, `cliAudit.ts`, `stores.ts`.
Built later (2026-12-06): `machine status` audit line (`auditStatusView` in `auditStore.ts`: active size, archive count, total size from stat and the folder listing, never reading the log; `[warn]` with `machine audit prune --keep 20` above 20 archives, with `machine audit migrate` for an oversized log never cut; `--json` key `auditLog`; the entry count of section 5 is NOT in the line, it would read the whole file) and `machine log --follow` across a rotation (`archivedLinesAfter` in `cliFollow.ts` feeds the archive lines between the last `seq` shown and the first `seq` of the new active file, then the follower skips the tail it already showed, matched by `seq` AND hash; tests in `cliFollow.test.ts` and `activityFollow.test.ts`). Not covered: the status warning when the active file is above 4 MiB WHILE archives exist (the spec names no fix for that state).
NOT built: `machine audit merge`; `prune` and `migrate` through the daemon (they refuse while it runs); the Activity page chain note for archives and the `audit-pruned` row; the junction between the first segment read and the one before it in the Requests view; module routes (parity `audit verify` stays planned).
**Problem (todo #99):** `<configDir>/audit.log` never rotates; some readers read it whole. `run-log.md:28` states "a hash chain cannot" rotate: that is wrong, section 2 shows the chain splits at any line boundary with no re-hash.

## 1. How the chain works today (code)

| Fact | Code |
|---|---|
| A line is `{seq, prev, entry, hash}`; `hash = sha256("machine/audit/v1" 0 prev 0 seq 0 canonical(entry))` | `machine-core/src/audit.ts:8-17` |
| The first line has `seq 0` and `prev = GENESIS_HASH` (64 zeros); line i must have `seq === i` and `prev` = hash of line i-1 | `audit.ts:7`, `audit.ts:31`, `audit.ts:43` |
| Whole-chain verification parses and hashes every line; the first failure is `{ok:false, line, message}` | `audit.ts:30-56` |
| One line can be checked alone (`auditLineHashOk`), used by the page reader on the lines it read | `audit.ts:19-26`, `activity.ts:384` |
| A cut TAIL is invisible to the chain; `lastHash` exists so it can be anchored elsewhere (not done: T-27) | `audit.ts:4-5`, `threat-model.md` T-27 |
| The ONE appender class keeps `prev` and `seq` in memory, appends with `appendFileSync` (0600), never locks | `machine-cli/src/stores.ts:42-64` |
| Opening the class reads the WHOLE file, verifies the WHOLE chain, throws when broken (the daemon then does not start) | `stores.ts:49-55`, `daemonEntry.ts:158-160` |
| Writers outside the daemon build a fresh `FileAuditLog` per write under `withFileLock` (admin failure line; wake log) | `adminFailureAudit.ts:41-42`, `wakeAudit.ts:85-92` |
| `wake-audit.log` is the same class on another file (its own chain); no reader of it was found by grep | `wakeAudit.ts:10`, `wakeAudit.ts:88` |
| A write that fails refuses the request: `audit-unavailable`, "no audit, no execution" | `peerService.ts:496`, decision 49 |
| The run log DOES rotate (5 MiB, 5 files, rename, oldest deleted with no message when the delete works) | `runLogStore.ts:12-14`, `runLogStore.ts:45-81` |

Measured on this machine (read-only `wc`): `audit.log` 215 lines, 72,657 bytes = 338 bytes per line on average; `wake-audit.log` 203 lines, 104,049 bytes. The size problem is therefore NOT observed here; the busiest machine is unknown (section 9).

## 2. Why the chain survives a split

A chain is a linked list: cutting it at a line boundary changes no byte of any line. The first line of the new part already carries `prev` = hash of the last line of the old part (`audit.ts:16`) and a `seq` that continues. Rotation needs no header line, no re-hash and no signature; the only change to verification is where it starts: `(startSeq, startPrev)` instead of `(0, GENESIS_HASH)`.

Consequences for tampering (all by the hash links):

| Attack on an archived segment | Detected by |
|---|---|
| Edit inside it | its own line hash, if verified in full (`machine audit verify`, section 6); a junction check alone sees only the ends |
| Cut its tail, or replace the segment | next segment's first `prev` no longer equals its last hash (junction) |
| Delete a segment in the middle | `seq` gap and `prev` mismatch at the junction |
| Delete the newest archive | active segment's first `prev` points to nothing; refused at open (ROT-8) |
| Delete the OLDEST archives | NOT by the chain (a suffix of a chain is a valid chain). Detected by the missing `audit-pruned` entry (ROT-6); a deliberate attacker who also keeps the log tail consistent is the existing T-27 residual |
| Cut the tail of the ACTIVE segment | still invisible (unchanged, T-27) |

## 3. What "read whole" costs where (code paths)

| Reader | Reads | Code |
|---|---|---|
| Daemon start, and every out-of-daemon write (`admin-action-failed`, wake packet) | whole file, JSON parse and sha256 of every line | `stores.ts:49-55`, `adminFailureAudit.ts:42`, `wakeAudit.ts:88` |
| `machine requests`, Requests page (`GET /requests`, daemon command `requests`), peer `requests-list` answer (`makeRequestsListDeps`) | whole file as one string, split, whole-chain verify, parse of every line | `requestsView.ts:85-93`, `requests.ts:236-251`; callers `cliRequests.ts:113`, `commands.ts:258`, `requestsView.ts:159` |
| `machine log` / Activity page, the page itself | NOT whole: lines from the end in 64 KiB chunks, stops one entry past the page; `--since` stops at the first older entry | `activityLogs.ts:69-127`, `activityLogs.ts:311-314`, `activity.ts:404-418`, `activity.ts:604-617` |
| `machine log` / Activity, the TOTAL with no content filter | first look at the file in a process: whole file (counted once, then only the appended part); the CLI is one process per run, so every `machine log` pays it; the daemon keeps the cache | `activityLogs.ts:175-265`, `activityView.ts:14`, `activity.ts:581-590`, `run-log.md:39` |
| `machine log` with machine, outcome, period or text filter | one counting pass, at most 400,000 lines (then `totalExact` false) | `activity.ts:17`, `activity.ts:530-566`, `activity.ts:586-593` |
| Allowed page, last use of each entry | newest first, bounded by the same 400,000 lines | `allowedAnswer.ts:111-113`, `allowedUse.ts:20-30` |
| `machine log --follow` | tail only (64 KiB seed for the last link) | `cliFollow.ts:20-21`, `cliFollow.ts:66-87` |
| idle-suspend root script (Linux) | `tail -n 2000` of the file | `idleSuspend.ts:28`, `idleSuspend.ts:855` |

Premise corrected: the Activity PAGE is already incremental and already stops early on `--since`. What is still O(file): daemon start, out-of-daemon writes, the Requests view and the peer `requests-list`, and the unfiltered total of `machine log`.

## 4. Design

### 4.1 Layout

| Item | Rule |
|---|---|
| Active segment | `<configDir>/audit.log`, unchanged name and format: `tail`, the idle script, `--follow` and old tools keep working |
| Archive folder | `<configDir>/audit-archive/` (0700); for the wake log `<configDir>/wake-audit-archive/` (same class, ROT-12) |
| Archive file | `audit.<firstSeq>-<lastSeq>.log`, both as 10 digits zero-padded (`audit.0000000000-0000010407.log`), 0600, never modified after creation |
| Sidecar | `audit.<firstSeq>-<lastSeq>.log.meta.json` `{v:1, entries, rows, other, damaged, bytes}`: counts for the unfiltered total (ROT-10); informative, never trusted for a decision |
| Order | by `firstSeq` (lexicographic = numeric because of the padding); never by clock or mtime (the run log's `Date.now()` stamp, `runLogStore.ts:60-63`, is not needed: `seq` is the unambiguous order) |
| Contiguity | segment k+1 has `firstSeq = lastSeq(k) + 1` and `firstPrev = lastHash(k)`; a gap is an error naming both files |

### 4.2 Chain continuation

- `seq` keeps counting across segments (never restarts); no header line.
- Active segment's first line has `seq = S > 0` and `prev = hash of line S-1` (the last line of the newest archive).
- After each rotation the writer appends one chained entry `{event:"audit-rotated", archive, firstSeq, lastSeq, lastHash, entries, bytes}` (ROT-5): the boundary is sealed inside the chain, so renaming or swapping an archive file shows.
- `verifyAuditChain(lines, {startSeq, startPrev})`: defaults `(0, GENESIS_HASH)`, so every existing caller and test is unchanged; messages say "entry #n" (n = seq + 1) because "line n" is no longer the line number of a file.

### 4.3 Rotation (writer side)

Trigger: `size(audit.log) + incoming line > 4 MiB` (ROT-1), checked in `FileAuditLog.write` (the only appender, `stores.ts:59-64`), so the daemon and the locked out-of-daemon writers behave the same. The rotation itself runs under `withFileLock(file)`.

Cut rule (ROT-2): the archive gets every line except the newest 2000 (`AUDIT_KEEP_TAIL_LINES`, bounded to 1 MiB); the new active keeps those 2000. Reason: the idle script reads `tail -n 2000` (`idleSuspend.ts:855`) for "accepted, completed or held in the last N minutes" and open holds; a plain rename would leave it an empty or near-empty file right after a rotation, so it could judge the machine idle while a request is running. The constant is shared with `IDLE_AUDIT_TAIL_LINES`.

Crash-safe order (a crash leaves `audit.log` complete at every step until step 5):

1. Write the archive to `audit-archive/<name>.part` (lines up to the cut), fsync.
2. Write the sidecar `.part`.
3. Write the new active to `audit.log.next` (the kept 2000 lines), fsync.
4. Rename archive `.part` and sidecar `.part` to their final names.
5. Rename `audit.log.next` over `audit.log` (atomic replace).
6. Append the `audit-rotated` entry.

Open after a crash: `.part` files are deleted and the rotation is redone; archive final-named but `audit.log` still holds its lines (crash between 4 and 5): the overlap is detected (active `firstSeq <= newest archive lastSeq`) and step 5 is completed; both are said in the daemon log. Every step's failure is a refusal with cause and fix (`audit-unavailable`, P-2), never a skipped rotation: a log that cannot rotate keeps growing and says so once a minute until fixed (same rule as `runLogStore.ts:66-68`).

### 4.4 Open (daemon start and every writer)

| Step | Cost |
|---|---|
| Verify the active segment in full from `(firstSeq, firstPrev)` | O(segment) <= about 4 MiB |
| Junction of the active segment with the newest archive: last line of the archive (tail read, 64 KiB like `cliFollow.ts:21`, up to 1 MiB for a longer line) | O(1) |
| Junctions between archives: first and last line of each (two small reads per archive) | O(archives) |
| Full verification of archive bodies | NOT at open: `machine audit verify` (section 6) and the readers of section 5 |

Failure rules (ROT-8): the active segment broken, or its junction with the newest archive broken, refuses to open as today (`stores.ts:52-54`; the daemon does not start; the message names the file, the entry and the fix). A broken junction or gap between OLD archives does not stop the daemon (it cannot affect the head it appends to): it is a `[warn]` in the daemon log at start, a `warnings` entry in `machine status` and a chain note on the Activity page, until `machine audit verify` is clean or the archive is moved away.

## 5. Readers

| Reader | Change |
|---|---|
| Activity page / `machine log` lines | `auditLines` becomes the lazy chain active, then archives newest first (same shape as `sentLines`, `activityLogs.ts:306-310`: `yield*` per file, `reverseLines` opens a file at its first `next()`). A page inside the active segment opens no archive; `--since` stops the generator, so older archives are never opened (`activity.ts:404-418` already returns at the first older entry) |
| Chain note of the page | `checkWindow` compares consecutive lines regardless of the file they came from (`activity.ts:424-442`): a junction inside the window is verified for free |
| Unfiltered total | active: `countLogFile` as today; each archive: its sidecar (`rows`, `damaged`); a missing or unreadable sidecar is recounted from the archive and said in `notes` (`activityLogs.ts:204` wording), never guessed. Archives are never rewritten by the program, so a recount happens at most once per process |
| Filtered counting pass | unchanged code; the default retention (ROT-4: 20 archives of about 10,400 entries, plus the active segment) is about 210,000 lines, under `ACTIVITY_MAX_COUNT_LINES` 400,000, so `totalExact` stays true |
| `machine requests`, Requests page, `requests-list` | read the active segment, then archives newest first until the entries read span `REQUESTS_WINDOW_DAYS = 30` (ROT-9) or none is left; verification runs over the segments read plus the junction to the segment before them; `summarizeRequests` takes `{startSeq, startPrev}` (`requests.ts:237`). The answer carries `coverage {from, segmentsRead, segmentsTotal}`; the CLI prints `[info] pending requests cover the last 30 days (2 of 5 segments); older refusals: machine requests --all-segments` when segments were left out |
| Allowed page last use | `reverseLines` over the lazy chain (`allowedAnswer.ts:113`); `complete` is false when it stopped at the line bound OR when history was pruned (a use before the oldest retained entry is unknowable), and the page says which |
| `machine log --follow` (BUILT 2026-12-06, as designed: resume by `seq`; the retained tail of the new active file is skipped by seq and hash) | the active file shrinks and its head changes at a rotation: existing plan `replaced` (`activityFollow.ts:106`, printed by `cliFollow.ts:314`). Rule: on `replaced`, read the newest archive from the last `seq` seen onward, then the new active; no entry between two polls is lost (the run log still has that gap, `run-log.md:59`) |
| idle-suspend script | no change (ROT-2). A test pins the coupling of the two 2000 constants |
| `machine status` (BUILT 2026-12-06 without the entry count) | one line: `audit log: <entries> entries, active <KiB>, <k> archived segments (<MiB>)`, plus the `[warn]` of section 7 |

## 6. Verification command (new)

Today no command verifies the log: verification is the daemon start (`stores.ts:51`) and `machine requests` (`requests.ts:237`); `app-module-parity.md` line 14 ("No `machine audit` CLI command found") and table row 39 (audit history, list plus verify) say no such command exists.

`machine audit verify [--active | --segment <firstSeq>] [--json]`, read-only, no daemon, no passphrase, exit 0 clean, 1 broken, 2 usage:

- Default: every retained segment in full, oldest first, carrying `lastHash` into the next segment (`verifyAuditChain` with `startSeq`/`startPrev`), then the junctions, the sidecars (a count that differs from the recount is a `[warn]`), the `audit-rotated` entries against the files (name, range, last hash), and the `audit-pruned` entries against the oldest retained segment.
- One verdict line: `[ok] audit log verified: 10408 entries in 7 segment(s)` (each segment, `<file>: <n> entries, chain ok`, goes to the command log; B4, 2026-12-22). A failure is `[fail] audit log NOT verified: <file>: ... entry #5123 was modified: its content does not match its hash`, `Fix: keep a copy of <archive folder> and <audit.log> for the investigation`, `Details: <log>`; the warnings of the check are `[warn]` lines on stderr.
- "head missing": oldest retained segment starts at `seq > 0` and no `audit-pruned` entry covers `[0, firstSeq-1]` with `lastHash = firstPrev`: `[warn] entries 0..N-1 are gone and no audit-pruned entry says why (deleted by hand?)`. History lost is a warning, not a chain failure.
- The chain cannot show a cut tail of the newest data (T-27); the command says so in one line when the active tail is the last thing checked.
- The same function (`machine-core`, pure over lines and the segment list) serves the CLI and a later page (parity row 39).

## 7. Retention and the limit

**SUPERSEDED 2026-12-24 (owner decision, MACH-7):** the daemon deletes archives older than 90 days by itself, after sealing `audit-pruned`; see `2026-12-24_audit-retention-and-usage-stats.md`. Below, the original ROT-6 text (still true for `machine audit prune`, the warning above 20 archives and the manual path):

Decision (ROT-6): the daemon NEVER deletes a segment. At the limit it warns, loudly and on every surface; the person deletes with a command that records it.

| Event | What happens | What the user sees |
|---|---|---|
| More than 20 archived segments (`AUDIT_ARCHIVE_WARN_SEGMENTS`, about 80 MiB, about 210,000 entries) | rotation continues; nothing is deleted or refused | once per daemon start and once per rotation in the daemon log; `machine status`: `[warn] audit archive holds 21 segments (84 MiB), above 20: older history can be removed with machine audit prune --keep 20 (it is recorded in the log)`; same line on the Activity page |
| `machine audit prune --keep <n>` (n >= 1, required, no default) | lists the segments it would delete (range, first and last time, bytes), asks y/N (`--yes` for scripts), asks the daemon to write ONE chained entry `{event:"audit-pruned", firstSeq, lastSeq, lastHash, entries, oldestTs, newestTs, via}` BEFORE deleting, then deletes the archives and their sidecars | the list and the result; `machine log` shows the entry as a row of the active segment |
| Disk full or unwritable | the write fails: `audit-unavailable`, the request is refused with cause and fix (existing, `peerService.ts:496`) | the refusal message |

Why no automatic deletion (options in ROT-6): a deleted segment is evidence lost, the volume here is tiny (215 entries in the life of this machine), and an automatic delete is a silent loss in the sense of P-2. The run log deletes its oldest file silently on success (`runLogStore.ts:72-80`); that is a different, non-chained log and is not changed here (suggestion in section 10).

`prune` goes through the daemon's own writer when it runs (it holds the chain head in memory, `adminFailureAudit.ts:6-8`), else a locked append like the other out-of-daemon writers.

MACH-307 (incident: two entries with the same seq, a fork undetected for 2 h): the in-memory head is only a cache. Every `FileAuditLog.write`/`writeSeal` compares the file size with the one it left (one stat); when it differs (another writer appended or rotated) the head is re-read from the newest line, or from the newest archive when the active file is empty, and an unreadable last line refuses the write. The daemon's instance also takes `<file>.lock` (`lockWrites`) around the re-read and the append, the lock the other writers hold; instances whose caller already holds it must not set it (not re-entrant).

## 8. Migration of an existing single big log

Trigger: a writer or reader that opens `audit.log` finds it larger than 4 MiB and no `audit-archive/`, or a leftover `audit-archive/migration.json` (a crash).

| Step | Rule |
|---|---|
| 1 | verify the whole file once (what the daemon does today); a broken log is refused as today, nothing is migrated |
| 2 | cut at line boundaries into pieces of at most 4 MiB, the last 2000 lines staying in the active segment (ROT-2); each piece is COPIED out of `audit.log` to `.part` files, fsync; `audit.log` is not touched |
| 3 | write `audit-archive/migration.json` `{v:1, at, originalBytes, originalSha256, originalEntries, pieces:[{name, bytes}]}` |
| 4 | rename the pieces to their final names, write sidecars |
| 5 | atomic rename of `audit.log.next` over `audit.log` (the only step that changes the original) |
| 6 | append `{event:"audit-migrated", segments, entries, originalSha256}` |

Loud: daemon log `audit: migrated audit.log (N entries, X MiB) into K segments of at most 4 MiB; the chain is unchanged; undo with machine audit merge`; `machine audit migrate --dry-run` prints the same plan and writes nothing. No line is rewritten, so every hash stays valid: the pieces concatenated in order, plus the active segment, are the original bytes (the sha256 in `migration.json` proves it). A crash before step 5 leaves the original whole; a crash after is completed at the next open. Migration never prunes, even when K exceeds 20: the warning of section 7 applies instead.

Reverse: `machine audit merge` (read-only checks first, then writes `audit.log.merged`, compares with `migration.json` when it is present, atomic rename, removes the archives and sidecars; refuses when any segment was pruned, because the result would not start at `GENESIS_HASH`). Merge is the only way back to a build that does not know segments.

## 9. What was not grounded in code

- Real sizes of a busy machine; the time of any path above (no benchmark: the user forbids load). Everything is stated as O(...) from code.
- `createAuditFollower` internals and whether its first-line check works across `replaced` (`activityFollow.ts:206` not read in full); the follow rule in section 5 is a design, a test must prove it.
- Windows semantics of `rename` over an `audit.log` another process holds open (Node opens with share-delete, not verified here).
- That the daemon and a CLI writer cannot race: the daemon appends without a lock (`stores.ts:61`) while the no-daemon path locks (`adminFailureAudit.ts:42`); a CLI started while the daemon starts is not analysed (existing behaviour, not made worse).
- Where an owner-configurable setting would live (hold limits have one, `threat-model.md` T-64; its file was not read).
- That no other reader of `audit.log` or `wake-audit.log` exists: found by grep of `audit.log`, `auditLogFile`, `wakeAuditFile` in `packages/` excluding tests; the app-module backend reaches the log only through daemon commands (`app-module-machine/src/backend/activity.ts:5`).
- `describeHistory` of a new event name: unknown events fall in kind `session` and print `${event}` (`requests.ts:202-207`, `requests.ts:445-447`); readers for `audit-rotated`, `audit-pruned`, `audit-migrated` must be tested, not assumed.

## 10. Decisions (all reversible unless section 11 says otherwise)

| # | Decision | Options | Choice | Reason | Reverse |
|---|---|---|---|---|---|
| ROT-1 | Segment size | 1, 4, 16 MiB | 4 MiB (4,194,304 bytes), constant `AUDIT_SEGMENT_MAX_BYTES` | at 338 bytes per line (measured here) about 10,400 entries per archive; an open reads at most this much; run log uses 5 MiB (`runLogStore.ts:12`) | change the constant (old segments stay valid: the rule is a trigger, not a format) |
| ROT-2 | Where to cut | rename the whole file; keep the newest 2000 lines in the active file | keep the newest 2000 lines (`AUDIT_KEEP_TAIL_LINES` = `IDLE_AUDIT_TAIL_LINES`, at most 1 MiB) | the idle script's `tail -n 2000` and any reader of "the end" must still see recent entries; a rename leaves a window where a running request is invisible to the script | switch to rename (one branch), after a new idle script version reads the archive |
| ROT-3 | Layout and names | one file per day; per size with clock stamp; per size named by seq | by `seq` range in `audit-archive/` | order and gaps are readable from names; no clock; active file keeps its name | rename scheme: readers list the folder by one regex, one place |
| ROT-4 | Archive count | fixed cap that deletes; warn threshold only | warn threshold 20 archives (`AUDIT_ARCHIVE_WARN_SEGMENTS`), no deletion | with 20 archives the total stays under the 400,000-line counting budget (`activity.ts:17`); see ROT-6 | change the constant |
| ROT-5 | Seal entries | none; header line per segment; chained event after the cut | chained `audit-rotated`, `audit-pruned`, `audit-migrated` events | the boundary and every deletion are recorded in the chain (tamper-evident, not signed: T-27) and visible in `machine log`, with no second file | stop writing them; verify then reads the junctions only |
| ROT-6 | At the limit | auto-delete oldest + entry; stop accepting commands; warn only | warn only; deletion is `machine audit prune --keep n`, human-run, recorded BEFORE the delete | P-2 (no silent deletion), and refusing commands would turn a disk-usage notice into an outage | add auto-prune behind the same entry |
| ROT-7 | Verify command | none; extend `machine requests`; new `machine audit verify` | new, read-only, full by default, segment by segment | `requests` verifies only the 30-day window (ROT-9); `app-module-parity.md` row 39 asks for a verify surface | remove the command; open-time checks stay |
| ROT-8 | Failure at open | refuse on any archive problem; refuse only on the head's segment and junction | refuse for the active segment and its junction; warn for old archives | the head decides what the daemon appends to; an old damaged archive must not stop commands, but it is never silent (daemon log, `machine status`, Activity) | refuse on every break (one condition) |
| ROT-9 | Window of `machine requests` | all retained segments; 30 days; active only | newest segments until the entries span 30 days, `--all-segments` for all | the view is O(window) not O(retention); a hold or a refusal group straddling a boundary is inside the window; the cut is said in an `[info]` line, not silent | read all (one constant) |
| ROT-10 | Archive counts | recount every run; sidecar per archive; one index file | sidecar `.meta.json` per archive written at rotation | an archive never changes, so its row count is written once; the unfiltered total of `machine log` (one process per run) costs O(archives) tiny reads, not O(bytes) | delete sidecars: the reader recounts and says so |
| ROT-11 | Who rotates | daemon only; any writer | any writer through `FileAuditLog.write` under `withFileLock` | the out-of-daemon writers (`adminFailureAudit.ts:42`) construct the same class; a daemon-only rule would let them grow the file | restrict to the daemon: the no-daemon writers refuse with a message |
| ROT-12 | `wake-audit.log` | leave; same mechanism | same mechanism, folder `wake-audit-archive/` | same class (`wakeAudit.ts:88`) re-reads the whole file for every packet; no reader to change | opt out per file with a constructor option |
| ROT-13 | Migration | manual command only; automatic at open | automatic at first open of an oversized log, with `--dry-run`, loud, byte-exact | one-time, lossless, original untouched until the last atomic rename; waiting for the user would leave the slow path in place | `machine audit merge` |
| ROT-14 | Old build after a rotation | tolerate; refuse | refuses (fail closed, free): `seq` does not start at 0, so its chain check fails at entry 1 (`audit.ts:43-44`) and the daemon does not start (`stores.ts:52-54`) | cannot silently misread a log it does not understand | `machine audit merge` (needs every segment) |

## 11. Irreversible points and open questions (each self-contained)

**I-1. The first prune ends the way back.** After `machine audit prune`, the oldest retained entry no longer starts at `GENESIS_HASH`; a build that does not know segments (the check at `audit.ts:31`) can never again verify the log, and `machine audit merge` refuses. Going back to an old build then means abandoning the old chain (move the log away and start a new one, the advice of `stores.ts:53`). Before the first prune nothing is irreversible.

**I-2. Names stored in the chain.** `audit-rotated`, `audit-pruned`, `audit-migrated` and the archive file pattern, once written, stay in logs for good and every later reader must understand them. Choose before release; after release only additions are possible.

**Q1. Should the daemon ever prune by itself?** ANSWERED 2026-12-24: yes, archives older than 90 days (`2026-12-24_audit-retention-and-usage-stats.md`, D-7-2). Original text: Today: never (ROT-6). A person who ignores the warning grows the folder without bound (about 4 MiB per 10,400 entries). If the answer becomes yes, the rule needs a number (age or count) and still writes `audit-pruned` before deleting.

**Q2. Are the limits owner-configurable?** Today constants (ROT-1, ROT-4, `REQUESTS_WINDOW_DAYS`). Hold limits are owner-set (threat model T-64); doing the same needs the settings file and the strict bounds the other settings have.

**Q3. Is a 30-day window right for the pending list?** A refusal older than 30 days stops being listed unless `--all-segments` is given. If the user wants the pending list to be "everything ever refused", ROT-9 becomes "all retained segments" and the Requests page reads up to about 84 MiB per request at the warn threshold (cost not measured).

**Q4. External anchor of the chain head (T-27).** Rotation gives a natural anchor point (`audit-rotated.lastHash`), but sending it to peers is not designed here; the cut-tail residual stays.

**Q5. Should the run log (`runLogStore.ts:72-80`) stop deleting silently too?** Not part of this spec; same P-2 argument applies (a `[info]` line at deletion, or the same warn-only rule). Suggested, not decided.

## 12. TDD plan (write each test first, see it fail)

Core (`machine-core/src/audit.test.ts`, new `auditSegments.test.ts`, `requests.test.ts`, `activityPaging.test.ts`):

1. `verifyAuditChain(lines)` with no options behaves as today (existing tests unchanged).
2. `verifyAuditChain(lines, {startSeq: 5, startPrev: h})` accepts a segment that starts at 5; rejects `startPrev` of another hash, a wrong `seq`, an edited entry; messages say "entry #".
3. Split of a 30-line chain at every boundary: both halves verify, the pair verifies as a set; pure segment-set check: gap, overlap, swapped order, missing newest, tail cut, edited last line each name the right segment.
4. `audit-pruned` entry: oldest retained `firstPrev` equal to its `lastHash` is clean; absent or different is "head missing".
5. `summarizeRequests` over a suffix with `startSeq/startPrev`; a hold open across a boundary stays in `waiting`; refusal groups sum across segments.
6. `buildActivity` over a lazy two-file source: junction break inside the window is flagged (`checkWindow`); `--since` never advances into the archive generator (spy on the iterator).

CLI (`machine-cli/src/stores.test.ts`, `activityLogs.test.ts`, `requestsView.test.ts`, `cliFollow.test.ts`, new `cliAudit.test.ts`):

7. Rotation at the size limit: archive name, sidecar, active keeps exactly 2000 lines, `audit-rotated` entry, chain verifies across files, `prev`/`seq` continue in memory and after reopen.
8. Crash at each of the six steps (inject a throw): reopen yields a verifiable log, no line lost or duplicated, `.part` files cleaned, overlap case completed.
9. Reopen reads only the active segment plus junction tails (assert bytes read), and refuses when the junction is broken (active `prev` altered), warns when an old junction is broken.
10. Out-of-daemon writer (`adminFailureAudit`, `writeWakeAudit`) rotates under the lock; a second writer waits; the wake log rotates in its own folder.
11. Activity page: page 1 opens no archive (bytes); `--since 1h` opens none; page 50 opens as many as needed; unfiltered total equals the sum of sidecars; a deleted sidecar recounts with a `notes` sentence; a filtered count stays `totalExact` at 20 archives of 10,400 entries (fixture generated, not stored).
12. `machine requests`: 30-day window reads only the needed segments, prints the `[info]` coverage line, `--all-segments` reads all, the chain result covers exactly what was read.
13. `--follow` across a rotation: every entry once, in order, none lost between polls (resume by `seq`), the old-run-log gap not reproduced.
14. `machine audit verify`: clean set, edited archive body, deleted middle archive, deleted newest, deleted oldest without marker (warn), sidecar mismatch (warn), exit codes, `--json`, `--segment`.
15. `machine audit prune`: lists, refuses without `--keep`, y/N, `--yes`; writes `audit-pruned` before deleting (crash between: the entry exists, files remain, a rerun finishes); `machine status` warning appears at 21 archives and disappears after prune.
16. Migration: a generated 9 MiB chain splits into pieces of at most 4 MiB, concatenation equals the original bytes, sha256 matches, crash before step 5 leaves the original whole, `--dry-run` writes nothing, a broken original is refused untouched, K > 20 does not prune.
17. `machine audit merge`: restores the original bytes (sha256), refuses after a prune, refuses a damaged segment.
18. Downgrade: the current `verifyAuditChain` default (what an old build runs) rejects a rotated active segment at entry 1 (pins ROT-14).
19. Coupling: `AUDIT_KEEP_TAIL_LINES === IDLE_AUDIT_TAIL_LINES`; the idle script, run against a generated rotated tree (`audit.log` with exactly 2000 lines, an `accepted` 1 minute ago), still reports "not idle".
20. Module (`app-module-machine/src/backend/activityRoutes.test.ts`, `requestsRoutes.test.ts`): the answers carry the segment note and `coverage`; a scenario with archives (`scenarios.md`); `npm run check:layout` only if the page markup changes.
21. Relay suite (`npm run test:relay`) unaffected: no relay path touches the log.

Side effects and equivalents to review when building: the run log's silent deletion (Q5); `machine-webcrypto` has no audit twin (grep found none); `idle-suspend.md` (rule 3, line 49) states the 2000-line tail and needs one sentence on rotation; `run-log.md:28` is corrected by this spec.
