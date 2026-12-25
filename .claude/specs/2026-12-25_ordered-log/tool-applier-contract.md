# Tool applier contract

Status: sections 1-8 built 2026-12-25; section 9 built 2026-12-25 except what 9.5 lists (`packages/machine-cli/src/log/externalAppliers.ts`). Audience: the author of a tool (task, flow, queue) in another program. Vocabulary and guarantees of the wrapper: `wrapper-contract.md`; this file is the process-level contract.

## 1. What the tool receives

The daemon runs the executable once per decided command of the topic, on EVERY node, in log order, one at a time. One JSON object on stdin, at most `maxInputBytes` (default 32768):

```json
{"index": 12, "proposalId": "uuid", "origin": "<uuid of the proposer>", "self": "<uuid of this node>", "at": 1766620800, "topic": "task", "args": {"op": "new", "title": "x"}}
```

- `at` is epoch seconds set by the proposer, bounded by `log.skewBoundSeconds`, never below the previous command's `at`. It is not a certified wall clock.
- No shell, fixed argv, the command text is never in argv. Environment: PATH, SystemRoot, TEMP, TMP, TMPDIR, HOME, USERPROFILE, LANG only (no secret). Working directory: the folder of the executable.

## 2. What the tool returns

| Outcome | Rule |
|---|---|
| Applied | exit code 0 and ONE JSON line on stdout: `{"ok": true}` |
| Refused by the tool | exit code 0 and `{"ok": false, "cause": "...", "fix": "..."}`: recorded as failed with cause and fix |
| Failed | any non-zero exit: recorded as failed with the first line of stderr (200 characters) |
| Timeout | the tool is killed, recorded as failed (`timeoutMs`, per tool; default `defaultTimeoutMs` 30000) |
| Malformed | not exactly one JSON line, no boolean `ok`, more than `maxOutputBytes` (default 4096) on stdout: recorded as failed |

Child text is shown bounded on one line and never executed. Logs go to stderr.

## 3. Guarantees and honest limits

- Once per node per index, in index order: the next command is not started before the previous run ended.
- Crash window: the daemon can stop after the tool returned and before the position is saved. The tool is then called AGAIN with the same `index` and `proposalId`. The tool MUST be idempotent on `proposalId` (store the ids it applied, in the same atomic write as its effect).
- A failed or timed-out run is NOT retried: the log goes on, the tool state is the tool's business. A timed-out tool may have applied the command: dedupe by `proposalId` covers a later replay.
- The same command decided at two slots is run once (the first slot).
- The position is the one global cursor of the log, not one per topic: a failed command also moves it (see section 8).
- A decided command of a topic with no applier on this node is recorded as failed there ("no applier is registered ... for the topic"), visible in `machine distribute result <id>` on that node.

## 4. Determinism (D-LOG-5)

- The replicated state of the tool is a pure function of (state, command) in index order: same on every node.
- Time is `at`. Ids are derived from `proposalId` (hash of it and a fixed label). Sequence numbers (KEY-n) are assigned by the tool from its own state: `n = state.counter + 1`; a proposer never picks one.
- No clock, no random, no network in the apply of the replicated state. An effect outside it (start a run, notify) is the tool's choice per node, idempotent on `proposalId`.

## 5. Register (on each node, by its owner)

`<configDir>/log-appliers.json`, local, written by the owner, never carried by the network (hard rules 3 and 4). Read when the daemon starts: an invalid file stops the daemon, naming the file and the fix. Restart the daemon after a change. Edit it with the verbs (same validation as the daemon load; atomic write; local, no daemon call):

- `machine distribute applier add --topic <t> --exec <absolute path> [--arg <a>]... [--timeout-seconds n]`: refuses a topic that already has one (`remove` first). `--exec` is a path only: a command alias `<@name>` is refused (aliases are signed text of the allowed list).
- `applier remove --topic <t>`, `applier list`, `applier check [--topic <t>]`: `check` runs nothing; per topic `ok` or `[fail] cause` + `Fix:` (missing, not a file, not executable), exit 1 on any failure.
- `list` and each daemon start warn per topic: `N decided commands of topic X were NOT applied here: no applier` (from the retained results, `log.resultHistory`; they are not replayed once an applier is added).

```json
{ "v": 1, "defaultTimeoutMs": 30000, "maxInputBytes": 32768, "maxOutputBytes": 4096,
  "appliers": { "task": { "command": "C:/tools/task/apply.exe", "args": ["--machine-applier"], "timeoutMs": 60000 } } }
```

`command` must be an absolute path to an existing file (no PATH lookup). Refused topics: the seven log topics, `note`, `tally`, a topic with two appliers.

## 6. Submit and read the result

- Demos: `machine distribute note add <text>`, `machine distribute tally incr [--by n] | reset | show`.
- Any tool: `machine distribute submit --topic <t> --args-file <f>`; the file is one JSON object, at most 16 KiB (the daemon also applies `log.maxCommandBytes`, default 6000). Prints `done (entry n)`, or `queued as <id>; check with: machine distribute result <id>`. Exit 0 done or pending, 1 failed, 2 usage.
- Later: `machine distribute result <id>` (this node's outcome: pending with reason, done, failed with cause and fix).

## 7. Rights

The tool topic needs NO message right: only the seven log topics have handlers (`LOG_TOPICS` in `logWiring.ts`) and a command travels inside their payload. The sender needs message rights for those seven (`message-rights set`).

## 8. Not provided

- No claims, no leases, no locks: a "first claim wins" rule is the tool's own state, decided by command order.
- No per-topic access control (verified: the log checks only the topic pattern). Any machine allowed to send the log topics can submit any topic: the tool decides what `origin` may do.
- LIMIT (verified in code): `origin` is NOT authenticated. The proposer is authenticated (the ballot names the sender, `logService.ts:316,323`), but the command carries its own `origin` string and the voters only check that it names a registered machine (`logService.ts:186`); no signature of the origin is checked (the `checkCommand` hook does no signature check, command signatures are not built). So any enrolled machine allowed to send the log topics can submit or relay a command with ANOTHER machine as `origin`. Do not use `origin` for authorization (claims, leases, rights) until command signatures exist (follow-up).
- No retry of a failed run and no per-topic cursor: the cursor advances after a failure too (the log service records it as failed and goes on). A tool that must never skip a command has to stop the daemon itself, which this version does not support.
- No replay of past commands to a tool installed later.

## 9. Delta D-LOG-12: replicate the alias command (BUILT 2026-12-25, see 9.5 for the gaps)

Decision of the user (2026-12-25): `distribute` replicates OS-independent alias commands in the same order on every machine; the alias commands and allow requests come from the wrapper plugin of each tool, never from the tool or from `machine`. Sections 1 to 8 describe the built low-level path (topic + JSON args + one executable per topic); it stays valid and becomes the low-level form. `machine` knows no tool.

### 9.1 What changes (least change, existing machinery)

| Item | Rule |
|---|---|
| Replicated unit | a command TEXT with resolved values, e.g. `<@queue> push build.done --stdin`, plus an optional stdin body. The text carries typed values, never a path. Submit: `machine distribute [--stdin] -- <command words...>` (an alias command or a plain one: never required to start with `<@`; the words are after `--`; words without `--` that are not a verb are a usage error; a verb such as `result <id>` takes no `--`; `--stdin` = the standard input, UTF-8 text, becomes the body). Internal topic `cmd`, args `{text, stdin?}`; text 1-2048 printable ASCII, text + body at most `log.maxCommandBytes`, refused at submit with the numbers |
| Resolution | each node expands `<@name>` with ITS OWN signed alias table (`command-aliases.md`: per target machine, one text per OS), then matches the expanded line against ITS OWN allow list with `entryMatches` (same code as `machine run`), then launches it with the existing launch path (no shell unless the entry says so) |
| Caller identity for the allow check | the PROPOSER (`certificate.ballot.proposer`), looked up in the peer list of this node, its own list or else the default list (the rule of `machine run`); never `origin`. A proposer not registered on this node is refused. The allow entry carries a shell: the first shell of this platform with an allowing entry is used (`cmd`, `ps` on Windows; `sh`, `bash`, `ps` elsewhere); a deny entry in any of them wins. Limits (`times`, `until`) and the stdin rule of the entry apply and are counted/audited as a call of the proposer (`accepted`/`completed`, `via: ordered-log`) |
| Not allowed here | recorded as failed `not allowed here` on that node (there is no `skipped` state: the existing `failed` is used), with the fix (`machine admin allow ...`); the log goes on. Replicated state of a tool can diverge when nodes differ in policy: the plugin must install the same entries everywhere (9.3) |
| Context for the tool | environment variables, set by `machine` (added after the allow-list scrub: `RunOptions.extraEnv`), never part of the replicated text: `MACHINE_LOG_INDEX`, `MACHINE_LOG_PROPOSAL_ID`, `MACHINE_LOG_AT`, `MACHINE_LOG_ORIGIN`, `MACHINE_LOG_PROPOSER` (authenticated), `MACHINE_LOG_SELF`, `MACHINE_LOG_CATCHUP`. The JSON on stdin stays for `log-appliers.json` executables (now with `proposer` and `catchup`, and the same variables); for an alias command stdin is the replicated body, nothing else, and only when the entry declares an input |
| `MACHINE_LOG_CATCHUP` | always set, `1` or `0`. `1` when the index was already decided when this daemon started (applied after a restart, or while the machine was off), or when this process learned the entry through a `log-entries` fetch (or an already-decided answer to its own proposal) and not through the live decide round. Else `0`. A decide message that waited in the outbox for a sleeping machine arrives as a live decide: `0`. Not a certified fact: a tool that must not repeat an outside effect dedupes on `MACHINE_LOG_PROPOSAL_ID` |
| Result | exit code mapping below. No JSON protocol: the tool's own CLI is the applier. Output above `maxOutputBytes` (4096) or a run above `defaultTimeoutMs` (30 s) of `log-appliers.json`: killed, failed |

Exit codes of an alias command (`cmdApplier.ts`):

| Exit | Recorded | Divergent (future marker) |
|---|---|---|
| 0 | done | no |
| 10 | done, kind `refused`, reason = first stderr line (200 chars): the tool's own deterministic rule, same on every node | no |
| 75 | failed, kind `unsupported`, fix: update the tool on this machine | yes |
| other non-zero, timeout, cannot start, not allowed, unknown alias | failed (cause + fix) | yes |

`LogResult` and the stored outcome carry the optional `kind`; `machine distribute result <id>` prints `refused by the tool: <reason>` with exit 0. A tool applier (code) returns `{kind: 'refused'|'unsupported', ...}` from `apply` to use the same kinds.
| Existing verbs | `submit --topic --args-file` and `applier add|list|remove|check` stay (low-level, tools that want a JSON protocol). Topics of `log-appliers.json` and alias commands do not collide: alias commands use the internal topic `cmd` (refused as an applier topic) |

### 9.2 Answers to the queue-owner (a-f) and task-owner (1-7)

| Question | Answer |
|---|---|
| (a) no native binary; node + script | Fits the alias model: alias text is free signed text, so `<@queue>` = `C:/Program Files/nodejs/node.exe C:/.../queue.js` on Windows and a `node` path + `queue.js` on Linux/macOS, one text per OS per node (`command-aliases.md` section 2). The `log-appliers.json` path (section 5) takes an absolute node.exe in `command` and the script in `args` too, on every OS |
| (2) path changes at each `task cli update` | `machine` cannot resolve a program (non-goal of `command-aliases.md`). The alias text is signed: a changed bundle path means a new signed alias (admin passphrase) on every node. The tool must expose ONE stable launcher path that its updater keeps pointing at the current bundle; this is the tool's job, not `machine`'s. UNVERIFIED that task/queue can offer one |
| (b) atomic dedupe | Exactly-once cannot be had for an external process: the crash window (tool done, position not saved) is real. Each alias entry / applier declares `idempotent: true` (BUILT as ONE setting for every alias command of a machine, `cmdIdempotent` of `log-settings.json`, default `true`; a per-entry declaration is not built) (re-run after a crash, audit `log.apply.retry`, the tool dedupes on `MACHINE_LOG_PROPOSAL_ID`) or `false` (never re-run: recorded `failed: outcome unknown after a crash` with the fix). So "may duplicate after a crash" is allowed only when the plugin declares it; a push-like effect should use the proposal id as the event id |
| (c) size, queue payloads up to 64 KiB | Hard limit: payload 16 KiB before sealing, setting `log.maxCommandBytes` (default 6000), stdin to the tool 32 KiB, output 4096, timeout 30 s per tool (settings). 64 KiB does not fit. By reference (id + hash in the command, bytes carried elsewhere) is UNDESIGNED (O-5): until then the plugin refuses an over-size body loudly. Not built, not promised |
| (d), (5) origin | Not authenticated (section 8). `MACHINE_LOG_PROPOSER` is, and is what the allow check uses |
| (e), (1) how the plugin declares aliases and allow requests | The mechanism EXISTS: aliases are signed with `machine admin alias`, allow entries are asked with `machine batch-allow --manifest` (queue prints a manifest, task prints one entry). What is missing is the `distribute` plugin of each tool that prints them (9.3). `distribute` adds NO new mechanism: the plugin of a tool PRINTS (a) its alias definitions (name, one text per OS) and (b) its allow manifest (typed templates such as `<@queue> push <e:name(dot)> --stdin`), the admin applies them with the existing `machine admin alias` and `machine batch-allow` on EVERY node, once per (target, proposer) pair. Machine reads nothing from the plugin. Cost: N machines = N x (N-1) allow lists; a "same entries for every peer" shortcut does not exist (not built) |
| (3) project identity | `machine` offers nothing: the log has opaque commands. The replicated name of a project is the plugin's business (put it in the command text/args, for example the project key); the same name must resolve to a local project on every node. A node without that project: its apply fails there (`failed: unknown project <name>`, per-node result) and the log goes on; no later repair, no replay |
| (4) catch-up, snapshot | No snapshot, no compaction. A new or long-off node fetches EVERY decided entry from index 1 page by page from a reachable peer (`log-fetch`, `catchUpFrom`, read in code, not run on a real new node) and applies them in order: the alias, the allow entries and the message rights MUST be in place BEFORE its first catch-up, otherwise those entries are recorded failed/skipped and are not retried. A project that already has tasks is not imported: only commands after it are replicated, existing tasks stay local unless the plugin submits them as commands |
| (f) rights, join | Confirmed: no replay to a late applier, one global cursor, rights by hand per receiver. A joining machine needs: enrolment, the 7 log topics in the rights manifest (`message-rights set --file`), its alias table, the allow entries for every proposer, then its daemon started |
| (6) | 16 KiB per command, attachments by reference undesigned (see (c)) |
| (7) emit-once of outside effects | `self == origin` is NOT safe (origin is forgeable and the origin machine may be off while the others apply). Right rule: every node applies the replicated state; an outside effect runs on the node(s) named in the command itself (a `target` value in the replicated text, compared to this node by the tool) or on every node, idempotent on `MACHINE_LOG_PROPOSAL_ID`. If "the proposer does it" is wanted, compare `MACHINE_LOG_SELF` with `MACHINE_LOG_PROPOSER` |

### 9.3 Where the plugin lives

The REMOTE transport plugins exist (task: `plugins/machine` / `TaskWire`, `task/CLAUDE.md:162`; queue: `packages/plugin-remote`, `queue remote manifest`, `docs/remote.md`). What does not exist yet is the NEW `distribute` plugin of each tool: a sibling transport plugin that provides, and only it, the alias definitions per OS and the typed allow set, through the EXISTING mechanisms (`machine admin alias`, `machine batch-allow --manifest` / allow-set). The mechanism exists; the distribute plugins are to be written by the tool owners in their own repos (task-owner, queue-owner; design docs briefed by the coordinator). `machine` provides only the generic parts above. A remote allow that carries the operation inside stdin JSON (`task serve --stdio`) cannot restrict operations: a distributed command must be ONE typed alias command per operation. Contradiction with `wrapper-contract.md` (v5): its `submit(alias command + typed args)`, handler `{alias, args, targets}` and "tool registers a handler" describe a typed-args model that is NOT what 9.1 builds; section 1 and 2 of that file must be rewritten when 9.1 is built.

### 9.4 Build list (in order, each with its test first)

1. DONE `machine distribute [--stdin] -- <command words...>` + internal topic `cmd` (refused as applier topic and by `submit --topic cmd`); size check at submit.
2. DONE Apply path (`log/cmdApplier.ts`): `authorize` of machine-core (the code of `machine run`), `inputRefusal`, `runCommand`, the environment variables, `cmdIdempotent`, result mapping.
3. DONE `proposer` and `catchup` in the stdin JSON of section 1.
4. Help text DONE; `wrapper-contract.md` only has a status note (rewrite of its sections 1 and 2 not done); section 6 above is not yet reworded for the new verb (`submit`, `note`, `tally` stay until the follow-up removes them).

### 9.5 Gaps found while building (read before relying on it)

- The proposer is the machine whose ballot DECIDED the slot, not necessarily the submitter: a proposer that adopts an already accepted value of another machine decides it under its own ballot; and two nodes can hold different certificates (different ballots) for one slot, so the allow check could differ per node for the same command. Not tested with adoption. A signed command (follow-up) is the real fix.
- A node that is the proposer has no peer list for itself: its own commands are judged on its DEFAULT list. The admin must allow the text in the default list of every node, including the submitter.
- The existing launch path always runs through a shell (`cmd /c`, `powershell`, `sh -c`); "no shell" does not exist there. The alias line is launched with the shell of the allowing entry. A no-shell launch would be a new entry kind (signed policy change): not built.
- The `cmd` command carries no shell: the first shell with an allowing entry is used (see above).
- `skipped` does not exist as a state: not allowed / unknown alias are `failed`.
- Body is UTF-8 text only (carried in JSON).
- Not verified: `machine log` / `requests` display of the new `accepted` audit lines (`via: ordered-log`); the `catchup` flag after a restart with decided-but-unapplied entries (only the live/fetch cases are tested); a real run on Linux/macOS.
