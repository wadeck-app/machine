# Tool applier contract

Status: built 2026-12-25 (`packages/machine-cli/src/log/externalAppliers.ts`). Audience: the author of a tool (task, flow, queue) in another program. Vocabulary and guarantees of the wrapper: `wrapper-contract.md`; this file is the process-level contract.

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
