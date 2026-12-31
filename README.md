# machine

`machine` is a command line and a background daemon that run commands on your own computers, from one of them, under a strict allowlist signed by an administrator machine. A relay (a small server you name once) only introduces the machines to each other and authenticates them: it never carries a command.

Security model:

- Every machine registration and every allowlist (policy) is signed by the admin key. Nothing that widens rights is applied without that signature.
- The allowlist is exact: a command runs only if it matches an entry byte for byte, for that peer. No wildcard, no regex.
- The relay is untrusted and never carries commands. Peers talk directly.
- No message between machines is readable by the relay: the documents the admin leaves in an inbox (allowlists, revocations, new peers) and the approval of a new machine are sealed to the key of the machine they are for. The relay still sees who is addressed, when, how big, the type of document, and the addresses and presence of the machines.
- The admin key is protected by a passphrase you choose. It cannot be recovered. A machine enrolled through an approver that holds the key file also receives an encrypted copy (same passphrase); `machine status` shows `admin key copy: present` or `absent`.
- Machines talk over mutual TLS 1.3 with pinned keys.
- Every executed (or refused) command is written to a hash-chained audit log on the target.

Details: [threat model](.claude/specs/2026-11-13_machine-network/threat-model.md).

## 1. Install

Requires Node >= 24. The package is published on GitHub Packages (`https://npm.pkg.github.com`); npm needs the scope mapped to that registry and a token that can read packages (standard GitHub Packages setup, not covered here).

```
# ~/.npmrc
@wadeck-app:registry=https://npm.pkg.github.com
```

```
npm install -g @wadeck-app/machine-cli
machine --version
machine cli update          # later: install the latest published version now
```

Each machine needs `orch` for start-at-login (`npm i -g @wadeck-app/orchestrator-cli`).

## 2. Quick start

The name of a machine is its computer name in lowercase (`Midgard2.local` becomes `midgard2`). Use `--name` to override it when the identity is created.

### First machine (it becomes the admin machine)

```
machine setup relay.example.org
```

`setup` prints `Step n/6` headers:

1. Identity: created from the computer name.
2. Admin passphrase: typed twice (12 characters minimum, a warning below 20), then an optional hint (Enter = none). `--generate` makes a random one, shown once. The passphrase cannot be recovered.
3. Relay login: prints a relay login code such as `X35M-M87M`. Open the relay console (Tokens page), compare the code and the source address, then approve once. This gives MACHINE ADMIN rights (can approve machines, cannot manage tokens).
4. Enrolment of this machine: it approves itself with the passphrase just chosen.
5. Allow list: who manages what peers may run on this machine. `[1]` the admin (default, Enter): nothing to set up here, `machine admin allow <this machine> -- <command>` on the admin machine. `[2]` this machine itself: independent of any other machine, a local passphrase is chosen now (the `machine policy local enable` flow). `--policy admin|local` answers without a question (required in scripts; without a terminal and without the flag the default is `admin`, with a warning). The summary and `machine status` show the mode.
6. Summary and next steps.

Run it again after an interruption: what exists is kept.

### Every other machine

On the new machine:

```
machine join relay.example.org
```

It prints a relay login code (machine level: it only gives this machine access to the relay), waits for the admin, then shows a security code. On the admin machine:

```
machine admin approve
```

Once enrolled, `join` asks the same "Allow list" question as `setup` (step before the end; `--policy admin|local` answers it; not asked with `--no-wait`). On the admin machine, `approve` shows the new machine, asks y/N and the admin passphrase, then prints a security code. With several pending machines it lists them: pass the id (`machine admin approve <id>`). A candidacy expires after 15 minutes. After Ctrl-C or a timeout: `machine join --resume`. The enrollment has no expiry: trust ends when you revoke the machine (`machine admin revoke`); `--days <n>` (1 to 3650) sets a limit, after which the other machines stop trusting it until you approve it again.

### Without a relay (relay-free enrollment)

The relay is optional. `machine setup` with no relay creates the first machine of a network (identity, admin key) and says so. Any machine that already belongs to the network (it holds the encrypted admin key, so it need not be the one that ran `setup`) can enroll a new one:

```
machine admin invite                       # on a machine of the network (its daemon must run): prints a 4-digit PIN ONCE (stderr) and its address
machine join --via 192.168.1.20:47921      # on the new machine: the PIN is typed at a hidden prompt (never an option or a variable)
machine admin approve                      # on the machine that invited: admin passphrase, then the security code
```

The window is closed unless you open it, lives in the memory of the daemon (a restart closes it), lasts 15 minutes at most (`--minutes` only shortens it), takes ONE new machine, and closes at the first decision, with Ctrl-C or `machine admin invite --close`, or at the 3rd wrong PIN (then run `machine admin invite` again for a new PIN). A 4-digit PIN could be guessed offline by someone who sits between the two machines and records one exchange; the security code compared on the new machine and your admin passphrase still decide. The PIN creates no right: nothing is enrolled before `approve` and the code compared on the new machine (same as with a relay). With no relay, `approve` hands the new machine its documents over the same connection and exits 0 when the approval stands; machines that are offline are named with `machine admin resend <machine>` to run later. `machine list` shows `presence: online|offline (dialled ...)` there. `machine run`, `ping` and `list` also work with no relay: they use the last verified address of the peer (one `[warn]`), or `--address`, or an address pinned by `machine peer connect`.

Limits without a relay (said by the commands when they bite): `machine list` shows no `online` flag (presence needs a relay; `ping` dials), and two machines on different networks with no VPN or port forward cannot find each other: `join --via` then fails with that cause, and only a relay can introduce them. A machine that cannot be reached directly is told nothing at that moment: the same holds for EVERY admin command that signs and sends a document (`allow`, `block`, `allow-set`, `sign-policy`, `revoke`, `rename`, `alias`, `notify-to`, `share-key`, `distribute`). With no admin relay token they sign exactly as with one (admin key and passphrase), deliver directly to the machines that are online (acknowledged installation), exit 0 when the signed action stands and every online machine has it, and name each offline machine with the exact `machine admin resend ...` to run when it is online. Exit is non-zero only when the action itself failed or a machine answered and REFUSED a document. With a relay and its admin token nothing changes (direct first, relay inbox as the fallback). `machine admin forget-relay-record` only edits the relay's records: without a relay it says there is nothing to forget and points to `machine admin revoke`.

### The three kinds of code

| Code | Looks like | What you do |
|---|---|---|
| Relay login code | `X35M-M87M` | Compare it with the one in the relay console, check the source address, approve there. If the console shows several codes, click this one; another code denies the request and you run the command again |
| Pairing code | 8 digits | Scripts only (`machine admin login <code>`) |
| Security code | `31447 56532 70010 53274 49389` | Compare the one shown on the admin machine with the one shown on the new machine: it must read exactly the same. If not, answer `N` on the new machine and run `machine admin revoke <name>` on the admin machine |

### Why the security code is compared on the joining machine

The new machine has no secret shared with the admin yet, so everything the relay sends it can be forged by the relay, including a fake admin key. Only the code differs: the real admin machine shows the code of the real key. Answering `y` without comparing pins the relay's key and makes the relay the administrator of that machine. Compare through your own eyes or a channel the relay does not control. Full explanation: [getting-started.md](.claude/specs/2026-11-13_machine-network/getting-started.md), "Why the security code is compared on the joining machine", and threat model T-05.

### Start at login

On each machine, so it can receive commands:

```
machine startup enable
machine startup status
```

`enable` registers the orch job and starts the daemon now when it is not running (a startup job alone only starts at the next login of orch). Expect `[ok] daemon started (peer port N)`; a daemon that already runs is left alone. `--no-start` registers the job only. On Linux (and everywhere) check it with `machine status` (`daemon: running ...`) or `machine startup status`.

If you see `[warn] the job is registered but the daemon did not start ...`, or `machine status` says `daemon: NOT running`:

- Run `machine daemon` in a terminal: it shows the error that stopped it (Ctrl-C to end it).
- Read `machine cli logs` and `orch logs --job machine`.
- Once fixed, start it with `orch restart-job machine` (or `machine startup enable` again). Do not use `orch trigger machine`: it ignores the liveness check and starts a second daemon.

`join` and `setup` never do it by themselves unless you pass `--auto-startup` (which also starts the daemon; `--no-start` skips that).

## 3. Allow commands

On the admin machine. Nothing is allowed until you sign it.

```
machine admin allow laptop -- ls /var/log
machine admin allow laptop --shell sh -- uptime
machine admin allow laptop --list
machine admin allow laptop --remove -- uptime
```

- It shows the difference, asks y/N and the admin passphrase, signs, and sends the policy through the relay inbox.
- `--shell cmd|ps|bash|sh`: when omitted, the shell is the one of the platform of the ADMIN machine (the command says so with an `[info]` line). From Windows to a Linux target, pass `--shell sh`.
- The command is matched exactly as written: a different spacing or a different shell is a different entry.
- `machine allowed laptop` shows what is allowed there per the last policy signed on this machine (entries per shell, version, date). Read-only, no passphrase. The list installed on the target is asked there: `machine policy allow --list`.
- `--out <file>` also writes the signed policy to a file; install it on the target with `machine policy install <signed.json>` or send it with `machine admin resend --policy <signed.json>`.
- `machine admin allow` assumes the target has no policy signed elsewhere. A target that holds one signed from another machine refuses with `policy changed, reload`.

Several entries at once: write a draft, sign it.

```
{ "v": 1, "target": "<uuid of the target, lowercase v4>", "version": 1, "baseVersion": 0,
  "defaults": [ { "shell": "sh", "command": "uptime" }, { "shell": "sh", "command": "df -h" } ],
  "peers": {} }
```

```
machine admin sign-policy draft.json            # shows it, asks the passphrase, sends it through the relay
machine admin sign-policy draft.json --out signed.json
```

`version` must be `baseVersion + 1`, and `baseVersion` the version currently applied on the target. `machine resolve <machine>` shows which machine a reference means.

### Typed entries and lifetimes

An entry can be a template: fixed words and `<label:type>` placeholders, a whole word or after a flag. A value is accepted only if it is made of the characters its type allows (a short whitelist per type, nothing else) and it never starts with `-`.

```
machine admin allow laptop --shell sh -- "orch logs <job:name> --tail <n:int(1,500)>"
machine admin allow laptop --shell sh --for 2h -- "journalctl -u <u:enum(ssh.service|machine.service)> --lines=<n:int(1,500)> --no-pager"
machine admin allow laptop --shell sh --times 5 -- "task show <id:hexid(8)> --json"
```

| Type | Accepts |
|---|---|
| `int(min,max)` | digits only, no sign, no leading zero, 10 digits at most, inside 0..2147483647 |
| `duration(min,max)` | digits then `s`, `m`, `h` or `d` (`90s`, `2h`), bounds in seconds, at most 365 days |
| `name`, `name(dot)`, `name(max=N)` | letters, digits, `_`, inner `-` (inner single `.` with `dot`), 64 characters (128 at most with `max=`); Windows device names (`con`, `nul`...) refused on a Windows target |
| `port` | `int(1,65535)` |
| `hexid(n)`, `uuid` | lower-case hexadecimal, n characters (at most 64) / canonical 36 characters |
| `enum(a\|b\|c)` | exactly one listed word (letters, digits and `. _ : @ + -`, 64 at most, not starting with `-`) |

- Before the passphrase you read the template, the lifetime, and two accepted and two refused examples built by the same validator (a sanity check, not a safeguard). A malformed `<` or `>` is refused, never kept as an exact entry; an entry is at most 2048 characters with 8 placeholders, and the command it can build is at most 2048 characters.
- A typed entry on a program that no type can make safe (`sudo`, `git -c`, `orch add`, `machine run`, `--token`...) is signed only after a loud `[warn]`. Prefer an exact entry there.
- Lifetime: permanent by default; `--times N` (1 to 10000 calls, counted per entry, not per value), `--for 30m|2h|7d`, `--until 2027-02-01` (end of that day, UTC) or `--until 2027-02-01T18:00Z`; `--for` and `--until` reach at most 365 days. Allowing an entry again with other limits replaces them (`limits updated`). `machine allowed <machine>` shows each entry with its number, `[typed]` for a template and the lifetime (`3 of 5 calls left` on the target).
- `--remove` takes the text of the entry, or `--index <n>` (the number shown by `machine allowed` or `--list`). Several matches (the same text under two shells) are listed and nothing is signed. `machine policy allow --peer <machine>` starts a per-peer list from the PERMANENT default entries only and names the limited ones it leaves out.
- A policy with a typed entry is version 2: a target that is not up to date refuses it (`machine cli update` there first). An exact-only policy stays version 1.
- The refusal a peer sees for a wrong value is the same as for an unknown command. The closest template and the failed rule (token number and rule, never the value) are in the audit log of the target: `machine requests --history`.

### Requests: what peers asked and could not run

```
machine requests                      this machine: commands refused because they are not allowed, newest first, with the command that allows each
machine requests --history [--peer laptop] [--since 3h] [--event refused] [--limit 100]   runs (exit code, duration), refusals, session events
machine requests laptop               admin machine: the pending list of a peer (admin passphrase; nothing runs on the peer)
machine requests --all                every peer, one passphrase; unreachable peers are reported
```

`machine requests` reads the hash-chained audit log of this machine (no daemon needed). A command the policy allows now is not listed. A broken log is a warning with its line, and what follows is marked `[UNVERIFIED]`. The remote list needs the admin key here and peers that run this version; it shows the pending requests only (the history is read on each machine). The Requests page of the app-core module shows the same for this machine. On the admin machine (policy mode admin) each pending row has an Allow button: a confirmation names the machine, shell and exact command, asks the admin passphrase, and signs the new policy IN THE BROWSER (the daemon and the module backend never receive the passphrase or the unlocked key; the page asks the app-core PIN first). It is `machine admin allow` with a browser signature; `machine allowed <machine>` then lists the command. Elsewhere (no admin key, mode local) the row shows the CLI command.

### Who manages the allow list of a machine

| Mode | Who signs the list | Commands |
|---|---|---|
| `admin` (default) | the admin key: delegation to the admin machine | `machine admin allow ...` on the admin machine (above) |
| `local` | this machine's own policy key, protected by a LOCAL passphrase, independent of any other machine | `machine policy ...` on this machine |

```
machine policy local                  # shows the mode of this machine
machine policy local enable           # switch to mode local (--hint <text> sets the passphrase hint)
machine policy allow -- ipconfig      # allow ONE exact command on THIS machine (--shell cmd|ps|bash|sh)
machine policy allow --peer desktop -- uptime   # the own list of one registered peer
machine policy allow --list           # read-only, works in both modes
machine policy allow                  # no command: lists what waits for your approval (= machine requests), then the next step
machine requests --full               # what waits, with the exact allow command of each row
machine policy allow --remove -- ipconfig
machine policy delegate               # give the list back to the admin
```

- `enable` creates the local policy key (passphrase typed twice, optional hint). The list starts EMPTY: an admin-signed list is kept unused, and `enable` asks y/N when one is in force.
- Every change shows the difference, asks y/N and the local passphrase, signs with the local key and installs the policy on this machine (no relay). Nothing is cached: the passphrase is asked every time. The app-module may later remember the admin passphrase; the CLI never does.
- In mode local, admin-signed policies are refused: `policy refused (wrong-mode): this machine manages its own allow list (machine policy delegate to give it back to the admin)`. `machine admin allow` on this machine is refused too. From another machine nothing tells it the target is in mode local: the refusal comes from the target.
- `delegate` asks y/N and the local passphrase; the list is EMPTY until the admin signs one. The key and the local policy are archived (`*.archived-<keyid8>`), never deleted.
- A forgotten local passphrase has no reset command: see [getting-started.md](.claude/specs/2026-11-13_machine-network/getting-started.md), "Forgotten local passphrase".
- `machine status` and `machine list` show the mode of this machine.

## 4. Run and test

```
machine run laptop -- ls /var/log               # runs one allowed command on a peer
machine run laptop --shell sh -- uptime
machine peer connect laptop --shell sh          # once: the default shell of laptop on this machine
machine allowed laptop                          # what is allowed there (policy signed here)
machine run laptop --address 192.168.1.50:47921 -- uptime   # skip the relay record
machine run laptop --no-wait -- uptime          # refused at once if not allowed (the old behaviour)
machine run laptop --wait 30m -- uptime         # wait up to 30 min for the owner of laptop
machine run-defaults --on-refusal fail          # make --no-wait the default of this machine
cat request.json | machine run laptop --stdin - --json -- "task remote-call"   # a payload on the stdin of the command (the entry must declare it)
cat request.json | machine run laptop --stdin - --stdin-format json --stdin-chars letters+digits+space -- "new-task"   # command not allowed yet: declare the rule of the input (held request, suggested allow line)
machine ping                                    # this machine -> relay, one line per step
machine ping laptop                             # real authenticated channel to a peer; runs nothing
machine ping laptop --count 3
machine list                                    # one line per machine: address and online state
machine status                                  # identity, enrollment, policy, revocations
```

**Input on stdin (decision 114).** `machine run <machine> --stdin <file|-> -- <command>` sends a payload (at most 512 KiB) to the stdin of the command; it is data, never part of the command line or the environment, and the audit log keeps only its size and SHA-256. The target accepts it only when the allow entry declares it: `machine admin allow laptop --shell sh --stdin json --stdin-max 64k --stdin-chars letters+digits+space -- "task remote-call"` (`--stdin text|json`; `--stdin-chars` is a mandatory whitelist, the families are listed by `machine admin allow --help`, `utf8-text` allows any text; the policy becomes version 3, a target that is not up to date refuses it by name). NUL, other control characters except the line feed and bidi controls are always refused; `json` is parsed strictly (depth 32, no duplicate key, no `__proto__`, `constructor` or `prototype` key). A held request keeps its payload in the memory of the target daemon only: `machine requests` there shows it escaped next to the rule the caller declared. When the command is not allowed yet the caller declares the input as a rule with `--stdin-format text|json --stdin-chars <families> [--stdin-max <n>k]` (optional for an allowed command; without it a payload for a command that is not allowed yet is refused `refused:input-declaration-missing`, never held): the target validates it, the payload must satisfy it, and the held request and the allow line it suggests come from that rule, never from the payload. The Allow dialog of the page does not handle inputs yet. **`--json` prints exactly one document for every outcome** (result, refusal, unreachable, unknown machine, usage) with a stable `code` (`ok`, `refused:not-allowed`, `refused:input-not-allowed`, `refused:input-too-large`, `refused:input-chars`, `refused:input-format`, `refused:input-declaration-missing`, `unreachable`, `timeout`, `denied`, `target-too-old`, `unknown-machine`, `usage`, ...); exit codes are unchanged. See [stdin-input.md](.claude/specs/2026-11-13_machine-network/stdin-input.md) and [run-log.md](.claude/specs/2026-11-13_machine-network/run-log.md).

**Agents: a value that changes (hex id, uuid, number, duration) makes a new held request and a new Allow per value.** `machine run --explain-pattern "<command>"` is offline (no connection, no key, nothing sent) and prints the typed template that covers it, what it accepts and refuses, and the Allow to ask for; exit 0 with a template, 1 when nothing varies (`--json`: `{"v":1,"ok":true,...}` or `{"v":1,"ok":false,"reason":"no-variable-token"}`). A refused `run` whose command a pattern would have covered offers the Allow of the pattern as its `Fix:` line (the exact command only is in the log, `--verbose`). Phase P1 only: the request in flight stays the exact command and the owner still signs; there is no `--pattern` flag yet. Snippet for the CLAUDE.md or skill of a tool that calls `machine run`:

```
Remote commands go through `machine run <m> -- "<cmd>"`; the owner allows one command SHAPE at a time.
A changing value (hex id, uuid, number, duration) in the command makes a new request per value: run `machine run --explain-pattern "<cmd>"` first (offline).
If it prints a template, ask the owner to sign it (`machine admin allow <m> --shell <s> -- "<template>"`, printed on its last line) and reuse the SAME template; never widen a type.
Never add `--times 1` to a pattern (the counter is per entry, not per value); give a reason with `--why`.
A held call waits for the owner: do not retry it with another spelling of the same command.
```

**Agents: a tool that needs several commands writes a manifest, checks it offline, then sends it as ONE set.** `machine batch-allow <machine> --manifest <file|-> --check [--json]` validates it (no connection, no daemon, no key, nothing written; exit 0 valid, 1 invalid, 2 usage). Without `--check` the same command SENDS the set to the target (one signed `allow-set-request` frame); the target stores it, answers the state of every entry (`waiting`, `allowed`, `renew-needed`, `different`, `declined`, `refused`, `withdrawn`, `expired`) and prints the set id and the digest (12 hex). `--status` re-reads it, `--withdraw <set-id>` withdraws your own set, `--ttl 10m..7d`, `--why <text>`, `--wait <10s..60m>` (exit 0 only when every entry is allowed; 4 partly, at once when the owner decided every entry; 5 the owner denied the set, the reason is printed; 6 expired, 7 withdrawn, 8 nothing). **A set grants nothing: only an admin-signed allow list adds entries. PARTLY BUILT: the owner decides a set on the admin machine with the CLI, the Requests page card is NOT built.** `machine requests <machine>` prints one ALLOW SETS block per open set (every entry as it would be signed, numbered, with its lifetime hint and status); `machine admin allow-set <machine> <set-id> --entries 1,3 | --all-entries [--for <d> | --times <n> | --until <date>]` signs the picked entries in ONE policy (y/N, then the passphrase, the same size check and delivery as `admin allow`) and marks the others declined; `--deny [--reason <text>]` refuses the whole set (no signature; the machine must be a notice recipient of the target). Typed phase 2 values (`path`, `host`, `ref`) are refused as not built. A target built before allow sets answers "update the target" (`machine cli update` there). Spec: [allow-set-request.md](.claude/specs/2026-11-13_machine-network/allow-set-request.md).

```
<tool> remote manifest > manifest.json     # JSON only on stdout: {"v":1,"name":"task remote","entries":[{"id":"flow-status","text":"flow status","why":"list the flows","times":50}]}
machine batch-allow <machine> --manifest manifest.json --check --shell sh --json   # in the tool's own tests; or: <tool> remote manifest | machine batch-allow <machine> --manifest - --check
<tool> remote manifest | machine batch-allow <machine> --manifest - --why "install of <tool>" --json   # send the set: read set.id, entries[].state, nextStep (exit 0 = the target answered, not "allowed")
machine batch-allow <machine> --manifest manifest.json --status --json   # later: the same question, creates nothing
```

Limits: 64 KiB, 1 to 50 entries, `text` at most 512 printable ASCII characters (exact command or typed template), `id` `[a-z0-9-]{1,40}` and unique, `times` or `for` never both, `stdin` as `machine admin allow --stdin`. Unknown and duplicate keys are refused; every error names the entry, the field, the cause and the fix.

**`machine run` waits by default.** A command the target does not allow yet is held up to 10 minutes: the owner of the target allows or denies it (`machine requests`, Requests page), an Allow runs it at once. The wait is for the OWNER'S APPROVAL, never for the command to finish: the peer stops a command after 60 s (exit 255, output so far kept). Machine only starts things, it does not wait for them: start a long job with a short command that triggers an event, a task or a flow. stderr says so once when the target has not answered after 2 s (`no answer yet: waiting for approval on laptop or still running, up to 10m (default; --no-wait to fail at once)`), `--json` stdout stays one document. **A script that relied on an immediate refusal now waits up to 10 minutes: add `--no-wait`**, or run `machine run-defaults --on-refusal fail` once on the machine that runs the script. Precedence, highest first: the flags (`--no-wait`, `--on-refusal wait|fail`, `--wait <10s..60m>`), the machine setting (`machine run-defaults`, file `run-defaults.json`), the built-in default (wait 10m). `--no-wait` with `--wait` is refused. The target holds at most 5 requests per peer and 10 per machine by default (`hold-limit-peer`, `hold-limit-machine`; the refusal lists the requests that fill the slots): wait for its owner to answer them, or use `--no-wait`. The owner of the target changes the limits with `machine hold-limits [--per-peer <1..20>] [--per-machine <1..50>] [--reset]` (file `hold-limits.json`, per machine at least per peer, applied by the running daemon at the next held request; no peer or policy can change it). See [hold-for-approval.md](.claude/specs/2026-11-13_machine-network/hold-for-approval.md).

The shell is part of the exact entry. `run` uses `--shell`, else the default set with `machine peer connect <machine> --shell` (said on stderr), else the platform of the caller (cmd on Windows, sh elsewhere). A Windows caller reaching a Linux target therefore needs `--shell sh` or the default. When a command is refused as `not-listed` but exists under another shell, the refusal names that shell (only the command you sent, never the list); the caller also prints what the policy signed here allows (10 entries at most).

- `run` needs no local daemon, but the daemon of the TARGET must run (`machine startup enable` there). `machine list` says so per peer.
- `run` returns the exit code of the remote command. Its own failures (refused, unknown machine, no connection) are 255 with the reason on stderr.
- `ping` needs no allowlist entry. `ping <machine>` also does the revocation catch-up with that peer. Exit codes: 0 ok, 1 failure, 2 usage, 3 unknown or ambiguous machine.
- A bare group shows its state, read-only: `machine admin` lists the candidacies waiting for approval (it never approves), `machine peer` the peers, `machine startup` the job status, `machine cli` the versions.
- Help: `machine --help` is one line per command; the long text of a command is `machine help <command>` (or `machine <command> --help`); also `machine help start | options | exit-codes`, `machine <group> --help`, `machine <group> <subcommand> --help` and `machine help <group>-reference` (the earlier long text of a group). A usage error is `[fail] <cause>.`, `Fix: <the command to type>` and the log line (3 lines).
- A label on EVERY machine (decision 116): `machine admin alias set <alias> <machine>` on the admin machine (y/N, then the admin passphrase; signed and sent to every machine through the relay). `rm <alias>` removes one, `list` shows them, `send` sends the list again (the retry of a failed sending); a machine approved later receives the stored list with its approval. An alias points to the machine's uuid, so a rename keeps it; it must not equal or look like a machine name or another alias. Every alias is a network alias: local aliases were removed (2026-11-29), `machine alias ...` fails with exit 2 and points here. A leftover `<configDir>/state.json` with local aliases is ignored; every command prints one `[warn]` naming them and the file to delete once they are network aliases. `machine list` shows the aliases of each machine. Not verified on a real network.
- Revoke a machine: `machine admin revoke <name>` (asks y/N and the passphrase, tells the other machines through the relay).
- Rename a machine without enrolling it again: `machine admin rename <machine> <new-name>` (y/N, then the admin passphrase; the other machines and the renamed one are told through the relay). Policies and aliases follow the machine; `machine run <old-name>` stops working. A failed sending exits 1 with the retry, `machine admin rename <new-name> <new-name>`. The admin machine itself can be renamed too (one new registration valid 365 days replaces the one each peer holds, pair secrets unchanged), and the Machines page has a Rename button on every row. Not verified on a real network (see the end of this file).

## 5. Wake a sleeping machine (Wake-on-LAN)

Not verified on real hardware yet (see the end of this file). Tune it per peer.

### How it works

The sender (the machine where you run `machine run` or `machine wake`) sends magic packets over UDP port 9, alternating:

1. a directed broadcast of the subnet shared with the target (first since 2026-11-22), then a probe window;
2. a unicast packet to the known IPv4 address of the target (pinned by you, else the relay record), then a probe window;
3. and so on, until the target answers or the limits are reached. Stored per-peer limits (`--wake-max-unicast`, `--wake-max-broadcast`) keep their meaning; only the default order changed.

Same LAN only: the packets leave from the machine that runs the command, so both machines must share a subnet. Another network gets an explicit error and nothing is sent. Wake-on-LAN gives no acknowledgement: the only proof is the target answering afterwards.

### Prerequisites on the target

- It must SLEEP (suspend), not be shut down. Its daemon starts at login, so a machine woken from power-off without auto-login does not listen.
- `machine startup enable` on the target.
- Wired Ethernet. Wake-on-LAN is a property of the wired network card. A Wi-Fi interface (named `wl...` on Linux) shows no `Wake-on` line in `ethtool` and generally cannot be woken.
- The MAC you give is the WIRED one, not the Wi-Fi one.
- Reserve its IP in your router (DHCP reservation): the unicast packet is sent to the known address, which must stay the right one.

### Linux target, step by step

```
ip -br link                                    # list the interfaces
ip route show default                          # the interface with the default route is the one in use
sudo ethtool <iface> | grep -i wake-on
cat /sys/class/net/<iface>/address             # the wired MAC
```

Read the `ethtool` output:

- `Supports Wake-on:` must contain `g`.
- `Wake-on: d` means disabled.
- `Link detected: no` means no cable.

Enable it (not persistent, lost at reboot):

```
sudo ethtool -s <iface> wol g
```

Persist it. Which recipe applies depends on who manages the interface:

```
nmcli device status
```

- `connected`: NetworkManager manages it. Use recipe 1.
- `unmanaged`, or no `nmcli`: look at `networkctl status <iface>`. A `Link File:` under `/run/systemd/network/10-netplan-...` means netplan generates the link (Ubuntu Server): use recipe 3.
- Otherwise use recipe 2. Warning: systemd applies the FIRST matching `.link` file in alphabetical order, so a `50-wol.link` is ignored when `10-netplan-...` exists (seen on the box of this project: the setting was lost at the reboot).

Recipe 1, NetworkManager (then reconnect that connection):

```
sudo nmcli connection modify "<connection name>" 802-3-ethernet.wake-on-lan magic
```

Recipe 2, any system with systemd-udev, independent of the network manager. Create `/etc/systemd/network/50-wol.link`:

```
[Match]
MACAddress=<wired mac>

[Link]
WakeOnLan=magic
```

Then reboot, or run `sudo udevadm trigger`, and re-check `ethtool <iface> | grep -i wake-on`. UNVERIFIED: it did not work on the box of this project, where netplan's `10-` link file comes first (use recipe 3 there).

Recipe 3, netplan (verified on the box of this project: `Wake-on: g` after a reboot). In the `ethernets:` block of the interface in `/etc/netplan/*.yaml`, add `wakeonlan: true`, keeping the indentation of the other keys:

```
    enp0s31f6:
      match:
        macaddress: <wired mac>
      set-name: enp0s31f6
      wakeonlan: true
```

Apply it with `sudo netplan try` (it goes back by itself after 120 s unless you press Enter), then reboot and re-check `ethtool <iface> | grep -i wake-on`.

Which address is woken: a unicast packet goes to the IP of the peer. If that IP belongs to the Wi-Fi card (the wired port has no IPv4 address, as on the box of this project), a sleeping machine cannot receive it on the wired card: the broadcast is what reaches it. Test each method alone with `machine peer connect <m> --wake-max-broadcast 0` and `--wake-max-unicast 0`.

If the packet still does not wake the machine, enable "Wake on LAN" in the BIOS/UEFI (the name varies: "Wake on PCI-E", "Power on by PCI-E"). Without a screen you cannot reach it: plug one in for a few minutes, or run `systemctl reboot --firmware-setup`. Try `ethtool` first.

macOS and Windows settings (UNVERIFIED, also printed by `machine wake-info`):

- macOS: System Settings, Battery or Energy, "Wake for network access". Keep the Mac on its power adapter.
- Windows: Device Manager, network adapter, Properties, Power Management: tick "Allow this device to wake the computer" and "Only allow a magic packet to wake the computer"; disable Fast Startup.

### On the sender

```
machine peer connect laptop --address 192.168.1.50:47921 --wake-mac aa:bb:cc:dd:ee:ff
machine wake-info laptop        # checklist for the target, filled with what this machine knows (sends nothing)
machine wake laptop             # wake now, wait for the answer, print the measured time
machine peer connect laptop --show      # effective values, "(default)" marks what nobody set
machine peer connect laptop --remove    # forget the settings of that peer
```

- The address and the MAC are typed by you, stored in `connections.json` and never learned from the relay. A pinned address wins over the relay record; `--address` on `run` wins over both.
- After `peer connect` with a MAC, `machine run` and `machine ping` wake the peer when it cannot be reached. `--type direct` keeps it manual (then `--wake` wakes on demand).
- `machine run laptop --wake -- ...` forces the wake for one command, `--no-wake` forbids it. Same on `machine ping laptop`.
- Only an unreachable or silent peer is woken. A refused connection is never woken (the host answered, no daemon listens) but is probed for the whole wait window in case the daemon is restarting; if it stays refused, run `machine ping <name>` once more, then start the daemon there (`machine startup enable` or `machine daemon`). Nor is an authentication, registration or revocation failure.
- A second wake of the same peer within 60 s by `run --wake` or `ping --wake` sends no packet (it still waits). `machine wake` ignores that cooldown.

### Timing options (per peer, on `peer connect`)

| Flag | Default | Range | Meaning |
|---|---|---|---|
| `--wake-probe <s>` | 5 | 1 to 60 | probe window after each packet |
| `--wake-wait <s>` | 90 | 10 to 600 | total wait for the answer |
| `--wake-max-unicast <n>` | 4 | 0 to 8 | unicast packets at most |
| `--wake-max-broadcast <n>` | 4 | 0 to 8 | broadcast packets at most |
| `--wake-connect-timeout <ms>` | 3000 | 200 to 10000 | one probe attempt (connect and handshake) |
| `--wake-settle <s>` | 0 | 0 to 120 | pause after the answer, before the command |
| `--wake-broadcast <ipv4>` | broadcast of the shared subnet | an IPv4 | only needed when no IPv4 address of the peer is known |

A flag changes that value and keeps the others. Values out of range are refused, never clamped.

Tuning: a wake prints one line when the wait starts and one when the peer answers (`[ok] "box" answered after 14 s`); the details (`woken by unicast (probe window 3, 4.2 s into its 5 s)`, every packet) are in the log (`machine cli logs`, or `--verbose`). When the answer came after more than 80% of a window, it warns with the command that raises `--wake-probe` for that peer. If the answer always comes late, raise `--wake-probe` (a slow resume) or `--wake-connect-timeout` (a freshly resumed host answers TCP late and TLS later). "By unicast" names the last packet before the answer, not proof that it was the one that worked.

### Suspend the target with `machine install suspend`

On the Linux target, in a terminal: `machine install suspend` installs, through sudo with your own password, a root-owned script and a sudo rule for the one command `systemctl suspend` (`--dry-run` shows everything first, `--check` reports the state, `--refresh` writes it again to repair a hand edit, `--remove` undoes it; `machine install` lists every item with its state). It prints the `machine admin allow <machine> --shell sh -- /usr/local/bin/machine-suspend` line to run on the admin machine; after that every trusted peer can suspend the machine with `machine run`, and wake it with `machine wake`. UNVERIFIED on a real box (`.claude/specs/2026-11-13_machine-network/install.md`).

### Trace and limits

- Every packet is recorded in `<configDir>/wake-audit.log` (hash-chained, written before the send; "sent", never "woke"). If the log cannot be written, no packet is sent.
- Verified once, on one machine: a Linux box (wired Intel I219-LM, `Wake-on: g` kept across a reboot with netplan `wakeonlan: true`) suspended with `systemctl suspend` woke from `machine ping` and answered after 12.2 s (packets: unicast, broadcast, unicast, answer 2.2 s into the third 5 s window), on the same LAN.
- Measured on that same box (a Windows sender), which is why the broadcast goes first since 2026-11-22: the default order (unicast first) answered after 13.9 s, the first unicast did nothing and the broadcast sent 6 s later woke it; broadcast only answered after 7 to 7.1 s; unicast only (4 packets) got no answer in the ~9 s observed (not a full 90 s run). The floor is the resume time of the box (about 7 s); a first packet that does not wake it costs one probe window. Why unicast does not wake it is not proven (a suspended host cannot answer ARP, so the sender may not be able to build the frame: unverified). One box only: other machines (Mac, work laptop, Wi-Fi) are unmeasured.
- Probe attempts that fail fast are retried every 500 ms (since 2026-11-22), an attempt that uses its whole `--wake-connect-timeout` is followed at once by the next.
- Not verified: which of the packets woke it in the first run (no acknowledgement); a Mac, a Windows machine, a Wi-Fi target; that a router or switch passes the directed broadcast; resume times of other hardware.
- Not across routers or VPNs. The "waker" role (a machine on the target's LAN that sends the packet for you, phase B) is not built.
- After a suspend the daemon is still running, so a locked screen is fine. A cold boot with disk encryption or without auto-login is not: the daemon does not start until someone logs in.

## 6. Update and uninstall

```
machine cli version         # installed version and latest published
machine cli update          # install the latest version now, then refresh the startup job and restart the daemon
machine cli rollback        # reinstall the version that preceded the last update
machine cli self-check      # check the install
machine startup disable     # stop starting at login, and end the running daemon
```

- The daemon also checks for updates at start and every 30 minutes. `autoUpdate: false` in `<configDir>/config.yml` turns that off; `machine cli update` still works.
- Before accepting an update, the updater runs `machine cli self-check` (release version, Node >= 24, writable folders, updater and app module present). A failed check rolls back. It only warns, never fails, when an old `@wadeck-app/machine-cli-<platform>` package (the removed native launcher) is still installed: `npm uninstall -g <that package>`.
- A remote command still running when the daemon restarts is cut. A development build refuses to update.
- `machine startup disable` first ends the running daemon (`orch kill machine`), then removes the job. It removes only a job it owns; otherwise it refuses and names the command to run.
- Update EVERY machine, then send again what was lost. Since the documents are sealed, a machine that still runs an older build deletes them unread (it logs `N document(s) failed verification and were deleted`). After `machine cli update` everywhere, run `machine admin resend <machine>` (new or renewed machines, revocations by uuid) and `machine admin resend --policy <signed.json>` (policies). A machine that receives a clear document from an older admin refuses it and says `PLAINTEXT ... machine cli update`.
- Uninstall: `machine startup disable`, then `npm uninstall -g @wadeck-app/machine-cli`. Delete the configuration folder only if you accept losing the identity and, on the admin machine, the admin key.

## 7. Troubleshooting

`machine cli logs` (`-f` to follow) shows the trace of every command (the command line, its `[ok]`/`[warn]`/`[fail]`/`[info]` lines, exit code, duration) together with the updater and daemon lines. Redacted: everything after `--` is written as `<redacted>`, the value of secret-bearing flags too, 8-digit and 25-digit codes become `<code>`, passphrases are never written. `--help` and `--version` are not traced.

| Symptom | Cause | Fix |
|---|---|---|
| `admin login` or `setup` fails naming the `machine-admin` scope | The relay predates that scope | Update the relay. `machine admin login --full-access` is the explicit opt-in to a full-access token (nothing falls back to it by itself) |
| Join or admin login: request denied | A different code than the one printed was clicked in the relay console, or it was denied | Run the command again and click the code printed in the terminal |
| `unknown address` in `machine list` (or `no record published yet` from `run` and `ping`) | No address is known for that machine: with a relay it lists a machine only once its daemon has published its address record | On the target, `machine startup enable` (or start the daemon), then `machine list` again; or `machine peer connect <name> --address <host:port>` |
| `machine ping <machine>` shows an error per address | See the next three rows | `machine ping <machine> --address <host:port>` to test one address |
| Connection refused (`ECONNREFUSED`) | The host answered, no daemon listens | Start the daemon there: `machine startup enable` |
| Daemon not running after a reboot, `machine status` says `NOT running` (stale port file) | One known cause: the job runs the absolute path of the node that registered it, and that node is gone (`nvm uninstall`, node upgrade); `machine startup status` then warns. Not the only possible one | `orch logs --job machine` shows the error; run the job command shown by `machine startup` by hand. `machine startup enable` re-registers the job with the node that runs it (an update does it too) |
| macOS: request notices to the admin machine are never delivered, the audit line `notice-undelivered` names `EHOSTUNREACH` for every address, while `machine ping` run in a terminal works | macOS blocks the outbound LAN connections of a process started by launchd until it is allowed in Local Network (observed on a Mac M2: the same `node` connected over ssh) | System Settings > Privacy & Security > Local Network: allow `node` (and `orchestrator` if listed). No daemon restart was needed in the one case tested |
| Timeout, no answer | Host asleep, firewall, or wrong address | Wake it (section 5), check the firewall and the address; `--address` or `peer connect --address` to pin a good one |
| Another key answers | Wrong address | Pin the right one with `machine peer connect <machine> --address ...` |
| `refused by <machine>: no-policy: no policy is installed on this machine yet` | The target has no policy yet. Right after `machine admin allow` the policy is still in the relay inbox of the target: its daemon reads it within about a minute (10 s for the first 5 minutes after its daemon starts) | Retry shortly. `machine run` says `a policy (version N) ... was signed here ... it is not installed yet` when it knows one is on its way. Still refused after a few minutes: is the daemon running there (`machine list`, `machine startup enable` on the target)? Is the target in mode local (`machine status` there)? Otherwise `machine admin allow <machine> -- <command>` on the admin machine |
| Refused during authentication | Not registered there, revoked, clocks apart, or pair secret mismatch | `machine status` on both machines, check the clocks, approve again if revoked |
| `policy changed, reload: this machine is at version N, the document was edited from version M` | The target holds a policy signed from another machine | Read its version with `machine status` there, then sign a draft whose `baseVersion` is that version (section 3) |
| `policy refused (wrong-mode): this machine manages its own allow list` | The target is in policy mode local: it refuses admin-signed policies | On the target, `machine requests --full` lists what waits, `machine policy allow -- <command>` allows one, or `machine policy delegate` to give the list back to the admin |
| `"<command>" (shell sh) is not allowed for this peer` | The entry does not exist, or exists for another shell | `machine admin allow <machine> --list`, then allow the exact string with the right `--shell` |
| The admin token is refused (invalid or revoked, HTTP 401) | Token revoked in the relay console | `machine admin login --force` and confirm in the console (the old token is forgotten, not revoked: revoke it in the console) |
| `too_many_machines` at `admin approve` | The relay limit per token (10 by default) | `machine admin forget-relay-record <machine>` for machines that are gone |
| Security codes differ | Possible interference on the relay | Answer `N`, then `machine admin revoke <name>` on the admin machine |
| Wake does nothing although `Wake-on: g` | No physical link: `ip -br link` shows `NO-CARRIER`, or `cat /sys/class/net/<iface>/carrier` prints `0`. Wake-on-LAN cannot work without a link | Check the cable, the port and the router. `sudo dmesg \| grep -i <driver or iface>` shows the link up and down events |
| Accents come out as `?` or U+FFFD, `[warn] the output is not valid UTF-8 (probably an OEM code page)` | A Windows target writes its output in a code page that is not UTF-8 and is not one the daemon knows (or its page could not be read). Normally the daemon converts the OEM page of the target (437, 850, 852, 858, 860, 863, 865, 1252) and the caller prints `[info] output decoded from the target's code page cp850` instead | Nothing to do for the `[info]` line. For the `[warn]`: the command may set its own encoding (`chcp 65001`, or `[Console]::OutputEncoding` in `ps`), with the policy entry naming that exact string |
| A woken machine does not answer | See section 5 | `machine wake-info <machine>`; check `Wake-on: g`, the wired MAC, suspend rather than shutdown, the BIOS setting |

## 8. Where things are stored

The configuration folder is `--config-dir`, else `MACHINE_CONFIG_DIR`, else `~/.config/machine`.

```
<configDir>/
  _secrets_/            identity.json, admin.key.json (admin machine, and machines enrolled through it), relay.json, relay-admin.json, peers.json
  logs/<day>.ndjson     command, updater and daemon trace (machine cli logs)
  admin.json            pinned admin PUBLIC key
  policy.json           the signed allowlist of this machine (policy-state.json: highest version applied)
  connections.json      per-peer address and wake settings (no secret)
  peer-records.json     highest address record seq seen per peer
  audit.log             hash-chained log of executed and refused commands (daemon)
  wake-audit.log        hash-chained log of the packets sent by this machine
  wake-state.json       last wake per peer (cooldown)
  daemon.port.json      written by the running daemon
  config.yml            optional, autoUpdate
  log-settings.json     optional, command log settings (attachmentKeepDays 30, attachmentStoreMaxBytes 200 MiB)
  blobs/                files attached to actor messages (machine distribute --attach; see docs/tool-integration-rules.md, "Actors"), purged by itself
```

Secrets (keys, tokens, pair secrets) live only in `_secrets_/`. They never go to the repository, the logs, the error messages or the audit log. No passphrase goes on a command line or in an environment variable.

## 9. For developers

```
packages/machine-core        pure logic (no I/O): documents, policy, signatures, security code
packages/machine-transport   mutual TLS peer channel
packages/machine-exec        command execution under the policy
packages/machine-cli         CLI, daemon, updater, packaging (the published package)
packages/app-module-machine  admin page module for app-core
packages/dsl-lib-machine     UI components of the admin pages
packages/machine-webcrypto   browser-safe WebCrypto subset of machine-core (admin page)
.claude/specs/2026-11-13_machine-network/   decisions, threat model, specs
```

```
npm test
npm run typecheck
MACHINE_TEST_RELAY_MODULE=<poc-node>/tests/helpers/test-relay.mjs npm run test:relay
```

`test:relay` runs init, onboarding and offboarding against the real relay and needs a poc-node checkout with `npm ci` done (it is not part of `npm test`).

Specs: [decision log](.claude/specs/2026-11-13_machine-network/_index.md), [threat model](.claude/specs/2026-11-13_machine-network/threat-model.md), [getting started](.claude/specs/2026-11-13_machine-network/getting-started.md), [connectivity (Wake-on-LAN)](.claude/specs/2026-11-13_machine-network/connectivity.md), [startup](.claude/specs/2026-11-13_machine-network/startup.md), [packaging and update](.claude/specs/2026-11-13_machine-network/packaging.md).

## Not verified

- Relay-free enrollment (`admin invite`, `join --via`, `setup` with no relay) and the remembered-address fallback: tested on loopback in one process family only; never run on two real machines or against a real relay (one rehearsal with two real daemon processes on loopback). The other `machine admin` commands that send a document (`allow`, `revoke`, `rename`, ...) work with no admin relay token the same way (direct delivery, offline machines named; tested with real daemons on loopback only, never on two real machines). Without a relay there is no carrier: an offline machine learns only when `machine admin resend ...` is run again while it is online. The page cannot open the introduction window yet (routes exist, no page entry), and a policy allowed from the page to an offline machine with no relay is reported as an error that says it is recorded and how to send it (no 'offline' state in the page contract yet).
- Real wake on hardware: one Linux box only (see "Trace and limits"); the router and switch behaviour and other hardware are not verified.
- The macOS and Windows Wake-on-LAN settings; the Linux netplan recipe was run on one target, the NetworkManager recipe was not.
- The BIOS/UEFI names, `systemctl reboot --firmware-setup` and the router DHCP reservation come from general knowledge, not from a run of this project.
- The update chain (`cli update`, `cli rollback`) has not been run for real against the published registry as of the packaging spec.
- The startup job against the real `orch` was verified for a throwaway job only (startup.md).
- The GitHub Packages npm setup shown in section 1.
- `machine admin rename` (tested with a fake relay and two machines in one process; not run on a real network, the daemons were not started).
- The commands in this file were checked against the CLI help and sources, not run end to end for this document.
