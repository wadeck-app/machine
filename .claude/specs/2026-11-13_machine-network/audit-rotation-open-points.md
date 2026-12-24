# Audit rotation: open points (MACH-7, todo #99)

**UPDATE 2026-12-24:** D2b is DECIDED by the user: the audit journal is cleaned automatically after 90 days by the daemon (seal first, no stop-the-daemon); usage stats are a separate small store. Mechanism, stats store, wording fixes, work packages: `2026-12-24_audit-retention-and-usage-stats.md` (D-7-2 to D-7-14). D2b below is closed; its "Recommendation: Never" and "IRREVERSIBLE: the user decides" are historical. D4 stays open as a one-word freeze (section 5 of that file). D1, D2a, D3 stay as decided in D-7-1.

Memo, 2026-12-23. Read-only study; nothing was run. Spec of record: `audit-rotation.md` (decision 129, ROT-1..14, T-81). Cites are `file:line` of the working tree read today. "Inference" marks what was not read in code.

## 1. Current behavior (built)

Commits: `fa6baad` spec only; `24402a1` stage 2 (rotation, seals, migration, `machine audit verify|prune|migrate`, readers follow archives); `4d3ade4` `machine status` audit line and `machine log --follow` across a rotation. `24402a1`'s message lists as not built: audit merge, daemon-side prune/migrate.

| Claim | Code |
|---|---|
| Rotation happens in the one appender `FileAuditLog.write`, before the line is chained | `machine-cli/src/stores.ts:256`, `stores.ts:265-272` |
| After a cut it appends a chained `audit-rotated` seal; the notice says "nothing is deleted" | `stores.ts:271-272`, `stores.ts:277` |
| Opening an oversized log with no archive folder migrates it automatically, in the daemon and in any writer | `stores.ts:117`, `stores.ts:125-143` |
| Migration copies pieces out, the only change to the original is the last atomic rename; `migration.json` records the sha256 | `auditStore.ts:272-345` |
| `machine audit verify` is read-only and works while the daemon runs | `cliAudit.ts:13-14`, `cliAudit.ts:49-80` |
| `prune` and `migrate` refuse while the daemon runs (cause: it holds the chain head in memory; fix: `machine stop`); `--dry-run` is allowed before the guard | `cliAudit.ts:14-15`, `cliAudit.ts:21-26`, `cliAudit.ts:109-114`, `cliAudit.ts:158-163` |
| `prune --keep n` has no default, asks y/N (`--yes` skips), writes ONE `audit-pruned` seal BEFORE deleting; a rerun after a crash deletes without a second seal | `cliAudit.ts:84-85`, `cliAudit.ts:116-127`, `auditAdmin.ts:34-62` |
| The daemon never deletes a segment; at the limit it only warns (`machine status`: `prune --keep 20`; oversized log: `migrate`, "the daemon also migrates it by itself at its next start") | `auditStore.ts:348-359`, spec ROT-6 |
| After a prune the Allowed page marks last use incomplete | `allowedAnswer.ts:122-123` |
| No `audit merge` exists in code: the only hits are spec text and the migration message `undo with machine audit merge` | grep of `packages/` excluding tests: subcommands accepted are verify, prune, migrate (`cliAudit.ts:38`) |

Inference: the user-visible gap is that the daemon notice after migration (`stores.ts:143`) and spec section 8 promise `machine audit merge` as the undo, which does not exist. Check that the notice text at `stores.ts:143` does not itself name merge (it did not in the lines read; the spec's section 8 does).

## 2. Not built, and why each needs a decision

| Item | Today | Why it needs a decision |
|---|---|---|
| `machine audit merge` | absent; spec section 8 promises it as the way back, and as the way to downgrade to a build that does not know segments (ROT-14) | it rewrites the log's layout and deletes archive files; it must refuse after a prune (I-1); its value depends on whether a downgrade path is wanted at all |
| Daemon-side prune | CLI prune needs the daemon stopped (`cliAudit.ts:113`) | a running daemon owns the chain head; either stop it (today), or add a daemon command that writes the seal through the daemon's writer; and Q1 asks whether the daemon may ever prune alone |
| Daemon-side migrate | CLI migrate needs the daemon stopped (`cliAudit.ts:162`); the daemon already migrates by itself at start (`stores.ts:117`) | whether an online migration (daemon running) is worth building, since a restart already does it |

## 3. Decisions

### D1. Build `machine audit merge`?
Context: after rotation the log is a folder of files plus the active file. An older build refuses it (fails at entry 1, ROT-14). Merge would concatenate the segments back into one `audit.log`, byte for byte, so such a build could start again.
| Option | Does | Pros | Cons |
|---|---|---|---|
| Build it as specified | checks all segments, writes `audit.log.merged`, compares with `migration.json` sha256 when present, atomic rename, removes archives and sidecars; refuses after any prune | lossless undo; documented promise kept | new code and crash cases; deletes archive files after proving the merge (bytes preserved) |
| Do not build, document the manual downgrade | tell the user to move the log away and start a new chain (advice already at `stores.ts:53`) | zero code | abandons the old history on downgrade: evidence effectively lost to that build |
| Build verify-only variant | `merge --dry-run` that proves the concatenation equals the chain but writes nothing | cheap, safe | does not undo anything |
Check: hard rule 8 (no secret in audit) unaffected; T-81 (a) edit/cut/swap stays detected because merge verifies first (spec). No hard rule widens rights. Recommendation: build as specified, but last, behind a test that merge refuses after prune and after a damaged segment. Only if a downgrade is a real need; inference: there is a single user, so the need is small, and "do not build, edit spec section 8 and the migration message" is an acceptable answer.
Reversible: yes (a command can be removed; it never touches a pruned log).

### D2a. Let the CLI prune while the daemon runs (mechanism)
Context: prune must append the `audit-pruned` seal to the chain. The daemon appends from its in-memory head, so a second writer would fork the chain; hence "stop the daemon".
| Option | Does | Pros | Cons |
|---|---|---|---|
| Keep stop-the-daemon | refuse with `machine stop` (today) | simplest, tested | a prune interrupts remote commands; the daemon being stopped is itself noisy |
| New daemon command | CLI asks the daemon to write the seal through its own writer, then the CLI deletes the archives | no downtime, one writer | a new local command and a new authorization surface (who may ask the daemon to record a deletion); TDD plan; inference: the daemon already has local commands (`commands.ts`) to model it on |
| CLI takes the file lock and the daemon re-reads | daemon reloads the head after the lock | none found | the daemon appends without a lock (spec section 9 claim, `stores.ts:61`, not re-verified today): racy |
Check: P-2 satisfied either way (the deletion is recorded before it happens); T-81 (b). A local command must not let a remote peer trigger a delete (never exposed on the peer listener: inference, must be a test). Recommendation: keep stop-the-daemon. Prune is rare (above 20 archives, about 80 MiB), the refusal is loud and actionable.
Reversible: yes. Owner may decide.

### D2b. May the daemon ever delete archives by itself? (Q1)
Context: the spec chose "warn only" (ROT-6). Ignoring the warning grows the folder without bound (about 4 MiB per 10,400 entries; this machine has 215 entries in its life per spec section 1).
| Option | Does | Pros | Cons |
|---|---|---|---|
| Never (today) | warns on every surface | no evidence lost silently (P-2) | unbounded disk use if ignored |
| Auto-prune beyond N archives or an age | seal first, then delete | bounded disk | deletes evidence with no human; ends the way back to old builds (I-1) |
| Refuse commands at a hard cap | stops accepting | bounded | turns a disk notice into an outage (ROT-6) |
Check: T-81 (b) and (f); hard rule "no audit, no execution" (decision 49) makes a refusal an outage. Recommendation: Never.
IRREVERSIBLE class: yes. Any deletion of audit history is a loss of evidence, and the first prune ends the way back (I-1). The user decides.

### D3. Online migrate (daemon running)?
Context: an old oversized log is cut into segments. The daemon already does it by itself at start (`stores.ts:117`); the CLI command exists to do it early and to preview with `--dry-run`.
| Option | Does | Pros | Cons |
|---|---|---|---|
| Keep as is | CLI needs the daemon stopped; otherwise a restart migrates | nothing to build, lossless and byte-exact (sha256 in `migration.json`) | a long-running daemon stays slow until restart |
| Migrate inside the running daemon | a daemon command rotates the whole backlog | no restart | the daemon's rotation (`stores.ts:265-272`) already handles live cuts; inference: migration is a larger one, and its crash cases (`stores.ts:125-143`) would run while serving |
Check: the original stays untouched until the last rename (`auditStore.ts:307`), so no data loss on a crash; no hard rule touched. Recommendation: keep as is; tell the user in the message that `machine restart` also migrates (the `[warn]` already says the daemon migrates at its next start, `auditStore.ts:359`).
Reversible: yes. Owner may decide.

### D4. Irreversible names (I-2) before first release of the seals
`audit-rotated`, `audit-pruned`, `audit-migrated` and the file pattern `audit.<seq>-<seq>.log` are already written by built code (`stores.ts:271`, `auditAdmin.ts:51`, `stores.ts:248`). Once a user's log holds them, they cannot change. Not an open choice but a freeze: confirm the names now or rename before the first published build contains them. Inference: nothing in the tree says whether a published build already includes `24402a1`; not verified. IRREVERSIBLE after release: the user decides.

## 4. Summary of reversibility

| Decision | Reversible, owner decides | Irreversible, user decides |
|---|---|---|
| D1 merge | yes | |
| D2a daemon-side prune mechanism | yes | |
| D2b automatic deletion by the daemon | | YES (evidence loss, I-1) |
| D3 online migrate | yes | |
| D4 freeze of seal names and file pattern | | YES after release (I-2) |

Every actual prune is irreversible for that data; it stays human-run and confirmed, whatever D2a decides.

## 5. Not verified

- Hard rules 1-7, 9, 10 of `threat-model.md` were not read (only rule 8, rule 11 area and T-81); the checks above cite T-81 and decision 49 only.
- `session/decisions.md` has no mention of audit rotation; `.claude/plans/` was not searched past the grep (no hit).
- Whether the daemon appends without a lock (`stores.ts:61`, spec section 9) was not re-read; whether `stores.ts:143` names `audit merge` was not read in full.
- Whether any published build contains the seals (D4); no behavior was run, no tests.
