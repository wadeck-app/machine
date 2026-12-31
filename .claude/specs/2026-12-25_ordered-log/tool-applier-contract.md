# Tool applier contract

Status: BUILT 2026-12-25 except what section 9 lists. The only way a tool joins the ordered log is the replicated alias command (D-LOG-12, `packages/machine-cli/src/log/cmdApplier.ts`). The executable-per-topic path (`log-appliers.json`, `distribute submit|applier|note|tally`) was removed on 2026-12-25 by user decision. Audience: the author of a tool (task, flow, queue) in another program. Vocabulary and guarantees of the wrapper: `wrapper-contract.md`. `machine` knows no tool.

## 1. Replicated unit and resolution

`distribute` replicates OS-independent alias commands in the same order on every machine. Alias definitions and allow requests come from the wrapper plugin of each tool, never from the tool or from `machine`.

| Item | Rule |
|---|---|
| Replicated unit | a command TEXT with resolved values, e.g. `<@queue> push build.done --stdin`, plus an optional stdin body. The text carries typed values, never a path. Submit: `machine distribute [--stdin] -- <command words...>` (an alias command or a plain one; the words are after `--`; words without `--` that are not a verb are a usage error; `result <id>` takes no `--`; `--stdin` = the standard input, UTF-8 text, becomes the body). Internal topic `cmd`, args `{text, stdin?}`; text 1-2048 printable ASCII, text + body at most `log.maxCommandBytes`, refused at submit with the numbers |
| Resolution | each node expands `<@name>` with ITS OWN signed alias table (`command-aliases.md`: per target machine, one text per OS), matches the expanded line against ITS OWN allow list with `entryMatches` (same code as `machine run`), then launches it with the launch path of `machine run` |
| Caller identity for the allow check | the PROPOSER (`certificate.ballot.proposer`), looked up in the peer list of this node: its own list, else the default list (the rule of `machine run`); never `origin`. A proposer not registered on this node is refused. The first shell of this platform with an allowing entry is used (`cmd`, `ps` on Windows; `sh`, `bash`, `ps` elsewhere); a deny entry in any of them wins. Limits (`times`, `until`) and the stdin rule of the entry apply and are counted/audited as a call of the proposer (`accepted`/`completed`, `via: ordered-log`). `completed` carries `exitCode`, `timedOut`, `truncated`, `durationMs` (active time) and `startedAt` (ISO, wall time of the spawn event of the child; absent when the launcher does not report it): `startedAt` minus the `accepted` ts is the pre-spawn wait, the tool's own first log line minus `startedAt` is the tool's start-up. Readers ignore unknown fields |
| Not allowed here | recorded as failed `not allowed here` on that node (no `skipped` state), with the fix (`machine admin allow ...`); the log goes on. Replicated state can diverge when nodes differ in policy: the plugin must install the same entries everywhere (section 8) |
| Context for the tool | environment variables set by `machine` (after the allow-list scrub: `RunOptions.extraEnv`), never part of the replicated text: `MACHINE_LOG_INDEX`, `MACHINE_LOG_PROPOSAL_ID`, `MACHINE_LOG_AT`, `MACHINE_LOG_ORIGIN` (authenticated by the origin signature), `MACHINE_LOG_PROPOSER` (authenticated by the ballot), `MACHINE_LOG_SELF`, `MACHINE_LOG_CATCHUP`. Stdin is the replicated body, nothing else, and only when the entry declares an input |
| `MACHINE_LOG_CATCHUP` | always set, `1` or `0`. `1` when the index was already decided when this daemon started, or when this process learned the entry through a `log-entries` fetch (or an already-decided answer to its own proposal). Else `0`. A `log-decide` is sent to every peer not left aside (R and the others) and is never queued (no outbox): a machine that was off learns by fetch, so `1`. Not a certified fact: a tool that must not repeat an outside effect dedupes on `MACHINE_LOG_PROPOSAL_ID` |
| `at` | epoch seconds set by the proposer, bounded by `log.skewBoundSeconds`, never below the previous command's `at`. Not a certified wall clock |

## 2. Result and limits

No JSON protocol: the tool's own CLI is the applier. Exit codes (`cmdApplier.ts`):

| Exit | Recorded | Divergent (future marker) |
|---|---|---|
| 0 | done; a non-empty first stderr line (200 chars) is kept as `note` and printed as `note: <line>` after `done` | no |
| 10 | done, kind `refused`, reason = first stderr line (200 chars): the tool's own deterministic rule, same on every node | no |
| 75 | failed, kind `unsupported`, fix: update the tool on this machine | yes |
| other non-zero, timeout, cannot start, not allowed, unknown alias | failed (cause + fix) | yes |

`LogResult` and the stored outcome carry the optional `kind` and `note`; `machine distribute result <id>` prints `refused by the tool: <reason>` with exit 0. Child text is shown bounded on one line and never executed. Logs go to stderr.

Limits of this machine, `log-settings.json` (every field optional, a damaged file is an error naming it): `cmdTimeoutMs` (30000, killed and failed), `cmdSlowPercent` (25, 1 to 100: a command that exits 0 in more than this percent of `cmdTimeoutMs` is done with a `slow: "<alias text>" took N ms ...` note, shown by `distribute result`, the submit output and `distribute status` (newest note); the rule for owners: a tool must answer well under the timeout, one that is killed makes the node divergent), `cmdSuspendTickMs` (1000, 1 to `cmdTimeoutMs`) and `cmdSuspendGapMs` (5000, 1 to 3600000): `cmdTimeoutMs` counts ACTIVE time, every tick the wall clock is compared with the expected tick and a jump above the gap (a machine suspend, MACH-306) is not counted in the timeout nor in `durationMs`; the done note says `a suspend of N ms was not counted`, a timeout after a suspend says it too; an event loop stalled longer than the gap is discounted the same way; `cmdMaxInputBytes` (65536, body above it is refused before the run), `cmdMaxOutputBytes` (4096, more is killed and failed), `cmdIdempotent` (section 3).

`leftAside` (list of machine names, default none): those machines are not probed, not counted in the reached set, not checked by the pre-check of `machine distribute`. They still fetch the commands they miss on contact and apply them on their own rules (a command they cannot run is recorded failed there). Meant for a machine that is not ready yet.

## 3. Guarantees and honest limits

- Once per node per index, in index order: the next command is not started before the previous run ended.
- Crash window: the daemon can stop after the tool returned and before the position is saved. `cmdIdempotent` (default `true`, one flag for every alias command of a machine; a per-entry declaration is not built) decides: `true` = the command is re-run (audit `log.apply.retry`), so the tool MUST dedupe on `MACHINE_LOG_PROPOSAL_ID`; `false` = never re-run, recorded `failed: outcome unknown after a crash` with the fix.
- A failed or timed-out run is NOT retried: the log goes on, the tool state is the tool's business. A timed-out tool may have applied the command.
- The same command decided at two slots is run once (the first slot).
- The position is the one global cursor of the log, not one per topic: a failed command also moves it.
- A decided command of a topic with no applier on this node (only `cmd` has one) is recorded as failed there, visible in `machine distribute result <id>` on that node.

## 4. Determinism (D-LOG-5)

- The replicated state of the tool is a pure function of (state, command) in index order: same on every node.
- Time is `at`. Ids are derived from `proposalId` (hash of it and a fixed label). Sequence numbers (KEY-n) are assigned by the tool from its own state: `n = state.counter + 1`; a proposer never picks one.
- No clock, no random, no network in the apply of the replicated state. An effect outside it (start a run, notify) is the tool's choice per node, idempotent on `MACHINE_LOG_PROPOSAL_ID`.

## 5. Rights

The command topic needs NO message right: only the log topics (seven, plus `log-outcome` of the awaited call) have handlers (`LOG_TOPICS` in `logWiring.ts`) and a command travels inside their payload. The log topics need NO message-rights entry either (D-LOG-13): enrolment implies them (`impliedByEnrolment` in machine-core), a revoked or unregistered machine is refused before the check. What protects a command is the `allow` list of each machine, not a message right.

### Pre-check before submit (D-LOG-14)

`machine distribute -- <command>` checks, with no network, whether each other registered machine would allow it, then submits only if none clearly refuses.

- Source: each machine sends every peer the view of what it allows THAT peer (topic `allow-sync`, implied by enrolment, sent on policy install, at daemon start, and when the daemon sees the policy files change: the admin machine installs its OWN policy from the CLI without telling the daemon, MACH-298); the receiver keeps the highest `body.version` per sender in `allow-cache.json`. Unsigned, prediction only: the apply side re-checks.
- Same decision as the apply (`authorizeInShells`, alias expansion with the aliases the view carries). Refused: exit 1, nothing submitted, cause and `machine admin allow <machine> ...` per machine. No view held: warning, submitted anyway.
- Not predicted: `times` counters, the OS of the target (shells tried are this machine's), a view above 16 KiB (the sender logs it, the receiver sees `unknown`). A stale view stays until a newer version arrives.
- MACH-346: a target's view arrives after it acknowledged a new policy (observed: 100 s), so a refusal is judged again on the copy signed here when it is acknowledged, newer than the view and of the same admin key. Each refused machine names the version, date and source it was checked against; the fix appears once.

## 6. Not provided

- No claims, no leases, no locks: a "first claim wins" rule is the tool's own state, decided by command order.
- `origin` IS authenticated (MACH-280): the command carries `sig`, the origin machine's signature (domain `machine/ordered-log-command/v1`) over every field of the command (`proposalId`, `origin`, `topic`, `args`), and every voter refuses a command whose signature does not verify against the key registered for the named origin (`checkCommandOrigin`, machine-core). A proposer that relays or adopts the command carries it unchanged, so it verifies everywhere. NOT guaranteed: a compromised enrolled machine still signs as itself; `MACHINE_LOG_PROPOSER` (the machine whose ballot decided the slot) can differ from `MACHINE_LOG_ORIGIN`; `at` is the proposer's and is not signed by the origin.
- MIXED BUILDS BREAK: a new voter refuses an unsigned command (`invalid-command: no origin signature`), an old voter accepts both. A command submitted by an old machine is therefore decided only if old voters are a majority, and one from a new machine works everywhere. Update every machine to the same build together. Commands left in `pending.json` by the old build are refused the same way and must be submitted again.
- No retry of a failed run and no per-topic cursor. A tool that must never skip a command has to stop the daemon itself, which this version does not support.
- No replay of past commands to a tool or alias installed later.
- No external applier by topic, no generic `submit`: a tool joins only through an alias command (removed 2026-12-25).

## 7. Answers to the queue-owner (a-f) and task-owner (1-7)

| Question | Answer |
|---|---|
| (a) no native binary; node + script | Fits the alias model: alias text is free signed text, so `<@queue>` = `C:/Program Files/nodejs/node.exe C:/.../queue.js` on Windows and a `node` path + `queue.js` on Linux/macOS, one text per OS per node (`command-aliases.md` section 2) |
| (2) path changes at each `task cli update` | `machine` cannot resolve a program (non-goal of `command-aliases.md`). The alias text is signed: a changed bundle path means a new signed alias (admin passphrase) on every node. The tool must expose ONE stable launcher path that its updater keeps pointing at the current bundle. UNVERIFIED that task/queue can offer one |
| (b) atomic dedupe | Exactly-once cannot be had for an external process: the crash window is real (section 3). A push-like effect should use the proposal id as the event id |
| (c) size, queue payloads up to 64 KiB | Fits (MACH-335): `log.maxCommandBytes` (139264), body to the tool `cmdMaxInputBytes` (65536), output `cmdMaxOutputBytes` (4096), timeout `cmdTimeoutMs` (30 s) |
| (d), (5) origin | Authenticated by the origin signature (section 6): `MACHINE_LOG_ORIGIN` can be trusted as "the machine that submitted it". The allow check still uses `MACHINE_LOG_PROPOSER` |
| (e), (1) how the plugin declares aliases and allow requests | Mechanism EXISTS: aliases are signed with `machine admin alias`, allow entries are asked with `machine batch-allow --manifest`. The `distribute` plugin of each tool PRINTS (a) its alias definitions (name, one text per OS) and (b) its allow manifest (typed templates such as `<@queue> push <e:name(dot)> --stdin`); the admin applies them with the existing commands on EVERY node, once per (target, proposer) pair. `machine` reads nothing from the plugin. Cost: N machines = N x (N-1) allow lists; a "same entries for every peer" shortcut is not built |
| (3) project identity | `machine` offers nothing: the log has opaque commands. The replicated name of a project is the plugin's business (put it in the command text, for example the project key); the same name must resolve to a local project on every node. A node without that project: its apply fails there (`failed: unknown project <name>`), the log goes on; no later repair, no replay |
| (4) catch-up, snapshot | No snapshot, no compaction. A new or long-off node fetches EVERY decided entry from index 1 page by page from a reachable peer (`log-fetch`, `catchUpFrom`, read in code, not run on a real new node) and applies them in order: the alias, the allow entries and the message rights MUST be in place BEFORE its first catch-up, otherwise those entries are recorded failed and are not retried. Existing tasks are not imported: only commands after it are replicated unless the plugin submits them as commands |
| (f) rights, join | No replay to a late applier, one global cursor, no rights to set by hand (the log topics need none). A joining machine needs: enrolment, its alias table, the allow entries for every proposer, then its daemon started |
| (6) | 136 KiB of JSON per command, attachments by reference undesigned |
| (7) emit-once of outside effects | `self == origin` is NOT safe (the origin machine may be off while the others apply). Every node applies the replicated state; an outside effect runs on the node(s) named in the command itself (a `target` value in the text, compared to this node by the tool) or on every node, idempotent on `MACHINE_LOG_PROPOSAL_ID`. If "the proposer does it" is wanted, compare `MACHINE_LOG_SELF` with `MACHINE_LOG_PROPOSER` |

## 8. Where the plugin lives

The REMOTE transport plugins exist (task: `plugins/machine` / `TaskWire`, `task/CLAUDE.md:162`; queue: `packages/plugin-remote`, `queue remote manifest`, `docs/remote.md`). The NEW `distribute` plugin of each tool does not exist yet: a sibling transport plugin that provides, and only it, the alias definitions per OS and the typed allow set, through the EXISTING mechanisms. The tool owners write it in their own repos. A remote allow that carries the operation inside stdin JSON (`task serve --stdio`) cannot restrict operations: a distributed command must be ONE typed alias command per operation.
## 9. Gaps (read before relying on it)

- The proposer is the machine whose ballot DECIDED the slot, not necessarily the submitter: a proposer that adopts an already accepted value of another machine decides it under its own ballot; two nodes can hold different certificates for one slot, so the allow check could differ per node. Not tested with adoption. The origin signature (section 6) does not change this: it authenticates the origin, not the deciding proposer.
- A node that is the proposer has no peer list for itself: its own commands are judged on its DEFAULT list. The admin must allow the text in the default list of every node, including the submitter.
- The launch path always runs through a shell (`cmd /c`, `powershell`, `sh -c`), the one of the allowing entry. A no-shell launch would be a new entry kind (signed policy change): not built.
- `skipped` does not exist as a state: not allowed / unknown alias are `failed`.
- Body is UTF-8 text only (carried in JSON).
- Not verified: `machine log` / `requests` display of the `accepted` audit lines (`via: ordered-log`); the `catchup` flag after a restart with decided-but-unapplied entries (only the live/fetch cases are tested); a real run on Linux/macOS.

## 10. Program path of an alias: junction rule

The program (first word) of an alias text must be one fixed word: letters, digits and `. _ / : @ + -`. No space (the text is split on spaces), no `~` (8.3 name), no `\`. Anything else never matches a typed entry.

- `machine admin cmd-alias set` and `machine policy cmd-alias set` refuse such a program before the question and the passphrase (`aliasProgramProblem`, machine-core) and print the link to create and the text to use instead. Windows: `mklink /J C:\ProgramData\machine\nodejs "C:\Program Files\nodejs"`, then `C:/ProgramData/machine/nodejs/node.exe ...`. Unix: a symbolic link from `/opt/machine/<name>` to the real folder.
- `cmd-alias list` and the `admin allow` review print a `[warn]` under an already signed alias that breaks the rule; nothing is refused there.
- Task and queue aliases follow this rule: the text names the link, never the real path.
- Not covered: a link target writable by a non-admin user (it replaces the program the admin approved).
- Heuristic: a space is detected only in a Windows drive path (`C:/...`).

## 11. Divergent marker (MACH-283)

There is NO resync: a command that ends `failed` or `unsupported` on a node is never replayed there, so that node's replicated state differs from the others for good.

- The log store (`applied.json`, key `divergentSince: { index, cause, fix }`) records the FIRST such apply on this node and never moves it. `done` (note included) and `refused` (exit 10) never set it.
- The daemon start prints `[warn] ordered log: this machine is DIVERGENT since entry N: <cause>. Fix: <fix>`; `machine distribute result <id>` prints the same as a warning.
- `machine distribute status` prints caught up / behind by n (decided minus applied, local) and the marker or `not divergent`.
- The fix text is the applier's own fix plus: repair the state of the tool on this machine (the tool owner, or re-create the replicated state), then run `machine distribute status --acknowledge`. No reapply verb exists.
- `status --acknowledge` clears the marker and writes one audit line (`divergent-acknowledged`, `actor`, index, cause), written BEFORE the clear (audit failure keeps the marker). It repairs nothing: a node acknowledged without repair stays divergent and silent.
- The marker is also DERIVED at read time: with no stored marker, the first `failed` result above `acknowledgedThrough` (set by the acknowledge to the applied index) makes the node divergent. The derived marker keeps the full reason as `cause` and carries a one-line fix (`If the tool state is fine since then (a later command of the tool succeeded): machine distribute status --acknowledge. Otherwise repair ...`); `status` prints the cause without its inner `Fix:`, command line shortened, bounded to 160 chars, so there is one `Fix:` only (the full reason stays in `result <id>` and `--json`). A state written by a build that did not set the marker is therefore divergent after the update, with no migration. A marker cleared by a build without `acknowledgedThrough` reappears once: acknowledge it again.
- Actor (MACH-320): the acknowledge is NOT admin-signed. It is a local act, authenticated by the loopback bearer token of the daemon (hard rule 1), and the `actor` of the audit line is the id of this machine. Reasoning: it grants no right and changes no replicated state, it only silences a warning on this machine; an admin signature would prove nothing the local audit chain does not, and a machine without its admin could not clear it. Anyone who can read `health_token` can already run every local verb.

## 12. Installing a tool's allow network-wide (MACH-282)

- The allow of a tool's commands is a policy (admin signature, one body per machine), not a log entry: `<tool> remote manifest | machine admin allow-set-all --manifest -`.
- One unlock, one review naming every machine and entry, then one policy per machine on its own base (own compare-and-set); `--machines a,b` narrows, `--check` signs nothing.
- Entries land in each machine's `defaults` list and alias table. A peer with an own list on a machine is NOT affected (named on the review).
- Skipped with the fix: machines in mode `local`, machines that cannot be read. Offline delivery is queued.
- Same commands everywhere, own program path per machine: write the entries with `<@name>` and give each machine its definition with `--alias-defs <file|->` (`{ "<machine>": [ { "name", "text" } ] }`). They replace the manifest `aliases` for that machine, follow the `cmd-alias set` rules (incl. the program-path guard, section 10) and are shown in full on the review. A machine that uses an alias with no definition (none given, none in the last policy held here) is skipped before the passphrase; an unknown machine name is an error. Without `--alias-defs` the manifest `aliases` are the same text for every machine; manifest v1 has no per-OS field.
- Needed before a replicated command runs: `distribute` refuses when a machine would not allow it (D-LOG-14), so run this first.
