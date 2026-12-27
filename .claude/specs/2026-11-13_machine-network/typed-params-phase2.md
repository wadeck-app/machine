# Typed parameters, phase 2: `path`, `host`, `ref`

**Status:** v0.2: section 3 BUILT (compound tokens, `date`, `name(slash,depth)`); the rest is still a v0.1 DRAFT, 2026-12-05, todo #81. DESIGN ONLY, nothing built, nothing decided: every "Proposal" below is open until the owner answers section 10. Extends `typed-parameters.md` (phase 1, built); its rules V1-V5, grammar, limits and "What a type cannot make safe" apply unchanged. Hard rules: `threat-model.md` section 8 (rule 3: whitelist, no regex, no wildcard).
**Evidence:** code read in `typedParams.ts`, `template.ts`, `policy.ts`, `launch.ts`, `run.ts`, `allowSafety.ts` (cited as file:line). Behaviour of git, PowerShell, cmd and ping on a target is general knowledge and NOT verified: section 9 lists what must be run on real targets before building.

## 1. Goal and non-goals

Goal: allow generically `git -C <p:path(...)> status` (bare `path` is refused: section 3 is the built alternative), `ping -c 3 <h:host(...)>`, `git log <r:ref> --` with one signed entry each.

Non-goals: a type never makes a program safe (see 7). Free text, URL, IPv6, regex, `@file`, environment variables, globbing: not in any version (`typed-parameters.md` "Not in any version").

## 2. Common rules (all three types)

- Pure grammar check in `machine-core` (`checkValue`, `typedParams.ts:292`), no I/O, imported by path by `machine-webcrypto` (one source, MACH-302). V1-V5 hold: printable ASCII, whitelist only, no leading `-`, validation on the exact string, no normalization.
- Each type has a description and sample values (`describeType`, `sampleValues`) so the pre-signing summary shows two accepted and two refused values produced by the same validator.
- Platform argument: `windows` when the target runs Windows (the target's platform, strict `windows` when unknown, as phase 1).
- Parser: the three heads move out of `PHASE_2` (`typedParams.ts:50,108`). Arguments are `key=value` pairs; unknown key, duplicate key, empty value: refused at signing with the accepted forms listed.

## 3. Compound tokens and constrained names

**Status:** BUILT (code in `template.ts` and `typedParams.ts`, imported by path by `machine-webcrypto`, MACH-302). Replaces the draft `path(root=...)`. The bare type `path` stays **FAIL / refused**: the `PHASE_2` guard of `typedParams.ts` still throws "planned for phase 2" for `path`, `host` and `ref`. Files under a root are reached by a fixed prefix, never by a free path value.

### 3.1 Compound token

A token may be `prefix<label:type>suffix`:

| Rule | Detail |
|---|---|
| placeholders | at most ONE per token (two, or `<a>-<b>`, is refused) |
| prefix | starts with `/`, FIXED_CHARS only, at least 3 non-empty segments (`/home/me/logs/`); the flag form `--flag=<...>` is unchanged and has no suffix |
| suffix | optional, FIXED_CHARS only (`.ndjson`) |
| fixed parts | no `.` or `..` segment in prefix or suffix |
| shell | `sh` and `bash` only; `cmd` and `ps` are refused with "sign it as an sh or bash entry" |
| types | `date`, `name`, `int`, `port`, `hexid`, `uuid`, `enum`; `duration` is refused; `path`, `host`, `ref` stay refused (phase 2 guard) |
| enum | a member made only of dots is refused in a compound token |
| length | `finalLength` counts prefix, maximum value and suffix |
| matching | the token equals prefix + value + suffix (no overlap); the middle goes through the type check |

### 3.2 Types added

- `date`: exactly `YYYY-MM-DD`, year 2000..2099, real calendar (`2028-02-29` ok; `2026-02-29`, `2026-13-01`, `2026-1-1`, trailing space refused).
- `name(slash,depth=N)`: `depth` 1..3, mandatory with `slash`, refused without it. Segments joined by single `/`, each follows the name rules: first character letter, digit or `_`, never a dot or `-`; `dot` keeps inner single dots only. No empty segment, no `//`, no leading or trailing `/`, at most N segments, `max` counts the whole value. On a Windows target every segment refuses reserved device names.
- Decision D-path-no-leading-dot: no segment of any `name` starts with a dot (no `.hidden`, no `..`), so a value can neither climb nor reach hidden files.

### 3.3 Preconditions of the admin (the grammar cannot check them)

| # | Precondition |
|---|---|
| P1 | No entry of any peer can create, modify or link anything under the fixed prefixes (`tee`, `cp`, `mv`, symlink or hard link creation, `tar -x`): a planted link escapes the root |
| P2 | The files under the prefix hold no secret (a value reaches any file whose name fits the grammar) |
| P3 | The machine configDir (`_secrets_`) is not under a signed prefix |
| P4 | The program is the real `ls`, `tail`, `grep` found on a scrubbed PATH (no wrapper or alias) |

### 3.4 Refusals and tests

Glob and expansion characters (`* ? [ ] { } ~ $`) are in no whitelist: a glob in a value or in a fixed part is refused. Tests (`machine-core`): `typedParams.date.test.ts`, `templateCompound.test.ts`, `policyCompound.test.ts`. NOT run: real `ls`/`tail` on a target, symlink and hard link behaviour (P1 is an admin duty, not checked by code).

## 4. `host(in=A|B|...)`, `host(suffix=S)`, `host(net=N/P)`

A bare `host` is refused at signing: `host needs in=, suffix= or net=`. Exactly one option per placeholder. The control is the option; the validator never resolves a name (pure, V4), so SSRF through a name is NOT covered (F5).

### 4.1 Grammar (value)

| Form | Whitelist |
|---|---|
| name | 1 to 253 characters of `a-z 0-9 - .`; labels of 1 to 63 characters separated by single `.`; a label starts and ends with `a-z0-9`; no `--` at positions 3-4 (blocks `xn--` punycode: homoglyph hosts); the LAST label contains at least one letter (so no `127.1`, `0x7f.1`, `2130706433`, `1.2.3`) |
| IPv4 | exactly four decimal octets, each `0` or `[1-9][0-9]{0,2}`, value 0 to 255, no sign, leading zero, hex, octal, or short form |
| not accepted | IPv6 (needs `:` and `[ ]`), trailing dot, upper case (V4: no case folding; admin writes lower case), `_`, scheme, port, userinfo, path, `@`, `%` (zone id) |

### 4.2 Options

| Option | Accepts a value when |
|---|---|
| `in=A\|B` | equal to one member; members are names or IPv4 literals under the grammar above; at most 64 members (enum limits) |
| `suffix=S` | value is `<one or more labels>.S` and S is a name with at least two labels; the bare suffix is not accepted (Proposal; Q9) |
| `net=N/P` | IPv4 literal inside the CIDR; P from 16 to 32; at signing a net that overlaps `0.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `224.0.0.0/4` or `255.255.255.255` is refused (Proposal; Q9) |

### 4.3 Must refuse

`-h`, `--help`, `-`; `127.1`, `0x7f000001`, `017700000001`, `2130706433`, `0177.0.0.1`, `1.2.3`, `256.1.1.1`, `01.2.3.4`; `[::1]`, `::1`; `evil.com@good.lan`, `good.lan#x`, `good.lan:80`, `http://good.lan`, `good.lan/x`, `good.lan.`, `Good.lan`, `a b`, `a_b.lan`, `xn--e1afmkfd.lan`, `-a.lan`, `a-.lan`, `a..lan`, label of 64 characters, name of 254 characters, non-ASCII dots (`U+3002`), NUL, controls, `evilgood.lan` against `suffix=good.lan` (needs the dot), `good.lan.evil.com`.

### 4.4 Shell interaction

Whitelist is `a-z 0-9 - .` only: nothing for any of the four shells to interpret. In `ps` a bare token of digits and dots (`1.2.3.4`) reaches a native program as a string. What the program then does with the host (ping sends ICMP; `curl`, `ssh`, `nc`, `wget` connect and may execute) is section 7: `host` is meant for `ping`, `nslookup`, `tracert`, `traceroute` and similar, and `admin allow` warns when it is used with a program that opens a data connection.

### 4.5 Posture

- `suffix=` on a domain the owner does not control hands a hostile DNS owner a way to steer a name to a private address: only use a LAN suffix or an owned domain (printed at signing).
- Observable effect of a `host` command: the target contacts that host. Allowing it lets a peer scan the target's LAN within the list. `net=` with a /16 is a scan primitive; recorded in T-95.

## 5. `ref`, `ref(max=N)`

For read-only git revisions (`git log <ref> --`, `git show <ref> --`, `git diff <ref> --`). A ref is a NAME, not a revision expression.

### 5.1 Grammar (value)

| Part | Whitelist |
|---|---|
| characters | `A-Z a-z 0-9 . _ - /` |
| first character | `A-Z a-z 0-9` (stronger than V3: no `-`, `.`, `/`, `_`) |
| length | 1 to 100 (default and maximum; `max=N` can only lower it) |
| segments (split on `/`) | non-empty; no segment starts with `.`; no segment ends with `.` or with `.lock`; no `..` anywhere; no `//`; no trailing `/` |
| Windows target | every segment also refused when it is a reserved device name (V5), because a loose ref is a file |

### 5.2 Must refuse (all are valid or dangerous in git revision syntax)

`-n1`, `--all`, `--output=x`, `--upload-pack=x`; `HEAD~1`, `HEAD^`, `@`, `@{u}`, `@{-1}`, `main@{yesterday}`, `a..b`, `a...b`, `^main`, `:/text`, `HEAD:path`, `main:file`; `ext::sh -c x`, `file:///x`, `https://x`, `user@host:x`; `a b`, `a*`, `a?`, `a[0]`, `a\b`, `a\`; `.hidden`, `a/.b`, `a.`, `x.lock`, `a/b.lock/c`, `/a`, `a/`, `a//b`, `refs/heads/` ; non-ASCII; NUL; longer than 100.

Consequences, stated: no ancestor (`~`, `^`), no range (`a..b`), no reflog (`@{`), no `rev:path`. `git log -n 20 <ref> --` uses a fixed `-n` plus an `int`. A ref that is 40 hex characters is accepted (it is in the whitelist), so is any branch name that looks like one; harmless.

### 5.3 Structural rule at signing (new)

A template holding a `ref` placeholder is refused unless a LATER token is the fixed word `--` (typed-parameters F12): without it git may read the value as a file name when both exist (`fatal: ambiguous argument` or, worse, a file is shown). The message names the fix: add a literal `--` after the ref. A ref is never allowed as the program, as a flag, or after `--`.

### 5.4 Shell interaction

`ref` characters are a subset of the `path` segment whitelist plus `/`, so the `sh`, `bash`, `cmd` and `ps` columns of 3.5 apply. Extra point for `ps` and `cmd`: the literal `--` token. Whether PowerShell passes a lone `--` to a native program unchanged is NOT verified (section 9); if it does not, `ref` entries are refused for `ps` at signing.

## 6. Wire impact: does an old build fail closed?

Yes, but at the granularity of the WHOLE policy document, not of one entry.

| Fact | Where |
|---|---|
| Types live only in the template text of a v2 body entry (`template` field); no new field, no new wire frame | `policy.ts:167-190` `readEntryText` |
| A build before this design refuses `path`, `host` or `ref`: this tree throws `TemplateError` "planned for phase 2 and is not available in this build"; a build without `PHASE_2` throws `unknown type` | `typedParams.ts:108-110`, `typedParams.ts:195` |
| `readEntryText` turns the `TemplateError` into `policy: <where> template "<text>" is refused: ...` | `policy.ts:178-186` |
| `assertPolicyBody` is called by `applyPolicy`; the throw becomes `{ ok: false, reason: 'malformed' }`: the document is not applied, version and previous lists stay unchanged | `policy.ts:296`, `policy.ts:379-385` |
| The webcrypto build uses the same `typedParams.ts` (imported by path), hence the same `PHASE_2` guard: an admin page built before this change cannot sign such an entry either | `machine-core/src/typedParams.ts` |
| The message that an old build prints names the type but NOT `machine cli update` (the hint exists only on the version-mismatch messages) | `policy.ts:314,317` against `typedParams.ts:108` |

Consequences:
- One `git log <ref> --` entry in a target's list makes every later edit of that list unappliable on a target that was not updated (not just that entry). Fail closed, but the admin sees `malformed` on the target, not on the admin machine.
- Proposal: raise the body version to 5 when a list holds a phase-2 type (`policyBodyVersion`, `policy.ts:96-100`, same mechanism as versions 3 and 4). A build that knows versions 1 to 4 then says `unsupported version 5 ... run machine cli update` (`policy.ts:313-315`) instead of an unexplained `malformed`. Cost: `v: 5` union, a body that holds only exact and phase-1 typed entries keeps `v: 1` or `2`. A policy mixing old and new entries is `v: 5` as a whole (Q1).
- Admin side: `admin allow` prints an `[info]` naming the update before the question when it signs a body above the oldest version, as phase 1 does (`typed-parameters.md` Old builds).
- Reversal after shipping: an entry with a phase-2 type, once signed and applied, is read by every newer build; removing the type from the parser makes that policy `malformed` on that build (fail closed, all of its entries lose force until re-signed). To retire a type: re-sign without those entries first, then remove the code.

### 6.1 Compound tokens: no version bump (decided)

The body version does not change: a compound token lives in the `template` text of an existing field, and a build before this change refuses it by itself, so the document is refused whole as `malformed` (fail closed). The old parser throws on `prefix<label:type>suffix` (not a whole placeholder, no `=<`), on `date` and on the options `slash` and `depth`. Cost: an old build says `malformed`, not `machine cli update`; a bump to version 5 would add the hint and stays possible (decision 156 draft). Not tested against a real old build (none available): this comes from reading the old parser.

## 7. What these types still cannot make safe

Additions to the table of `typed-parameters.md`:

| Case | Why |
|---|---|
| `git -C <path> <anything>` | the repository config of the target folder runs programs (`core.fsmonitor`, `core.pager`, `core.sshCommand`, `diff.external`, textconv, aliases, hooks of commands that write). `allowSafety.ts:31` already warns for `git -C`; `path` does NOT remove that warning. A `root` that no other user or tool writes reduces it; repos that agents or checkouts of unknown branches write are in scope of the warning |
| `git log/show/diff <ref> --` | read-only for git itself, but renders with config (pager, textconv, `diff.external`): same row as above, in a repo someone else can write |
| `git fetch/clone/pull <ref>` | `ref` is a name, not a remote; those commands write and connect: not for this type |
| `ping`, `traceroute` with a non-fixed flag set | flags stay fixed words (`-c 3`, `-n 3`); `-f` (flood) and `-s` are never placeholders |
| `curl`, `wget`, `ssh`, `nc`, `scp`, `rsync` with `host` | open a data connection and can execute or write (`typed-parameters.md` row of `-o`, `-e`): `admin allow` warns |
| a compound token whose program writes, executes or follows links under the prefix (`tee`, `cp`, `tar -x`, a script) | the grammar bounds the name, not the program: preconditions P1 to P4 of section 3.3 |
| any program given a `path` for writing (`tee`, `cp` destination, `rm`, `tar -x`) | the type validates the name, not what the program does with it; writes inside `root` are still writes |
| a `path` `file` that is a script run by the program (`node <file>`, `bash <file>`) | turns the type into code execution: warned at signing |

## 8. Tests (TDD, adversarial; extends phase 1 plan items 1, 4, 9, 11)

1. Table tests per type: every row of 3.3, 4.3, 5.2 refused with its rule name; boundaries (260, 261; 63, 64; 253, 254; 100, 101; 32, 33 segments); one accepted example per grammar branch.
2. Parser tests: missing `root=`, bare `host`, two options, unknown option, duplicate option, `ref` without a later `--`, `ref` after `--`, `path` as program or flag.
3. Real temp folders (POSIX and Windows CI): symlink out of `root`, symlinked `root`, FIFO, junction, `/var/log-evil`, same name in home and `root`, hard link (record the decision), case mismatch on macOS.
4. Wire tests: a build with `readsUpTo` below the new version refuses the body with the update hint; one with phase-1 grammar returns `malformed` naming the type; machine-webcrypto imports the same file (no copy); a policy with only phase-1 types stays at its lowest version.
5. End to end per shell (`cmd`, `ps`, `bash`, `sh`): sign, run an accepted value, run a refused value, read the audit log; with real `git`, `ping` on the target.
6. Counter test: a value refused by the run-time stage does not consume `maxCalls`.

## 9. To verify on real targets before building (not known today)

- `git -C C:/x status` under `cmd /d /v:off /s /c` and under `-EncodedCommand`; `git log HEAD --` under `ps` (does PowerShell pass `--`?).
- `ping -n 3 <host>` argument parsing on Windows; `ping -c 3` on Linux and macOS.
- `realpath` and ACL read of a root on Windows (junctions, short names, case) and macOS (case-insensitive default).
- Which git config keys a `git status` and `git log` actually execute on the git versions installed on the owner's machines.

## 10. Decision rows to append (not appended: `_index.md` and `threat-model.md` carry uncommitted edits)

`_index.md` decision log, next free number 153:

| # | Decision | Status | Date | Rationale |
|---|---|---|---|---|
| 153 | SPEC ONLY (#81, `typed-params-phase2.md`): types `path(root=R,file\|dir)`, `host(in=\|suffix=\|net=)` and `ref(max=N)` with the whitelists of sections 3-5; whitelist only, no regex, no DNS resolution, no relative path, no ref expression syntax | Proposed | 2026-12-05 | Lets common read-only commands be allowed once instead of per value. Reverse: keep the `PHASE_2` guard (`typedParams.ts:108`); nothing signed yet, no cost. After signing: see decision 156 |
| 154 | SPEC ONLY: `path` has two stages: the pure grammar and segment containment in `machine-core`, then a run-time stage on the target (`realpath`, file kind, config folder, `root` ownership) BEFORE the call counter is recorded | Proposed | 2026-12-05 | The admin machine cannot inspect a remote target's filesystem. Reverse: drop stage 2 and the type degrades to string containment (not recommended: symlink escape) |
| 155 | SPEC ONLY: `ref` is a name only (no `~ ^ @{ .. :`) and an entry holding it must have a later fixed `--`; `host` needs `in=`, `suffix=` or `net=` | Proposed | 2026-12-05 | A free ref or host cannot be bounded. Reverse: relax one rule by a new decision and a threat-model row; never by default |
| 156 | SPEC ONLY: body version 5 for lists that hold a phase-2 type (update hint on old builds); retiring a type needs a re-sign first | Proposed | 2026-12-05 | Old builds already fail closed (whole document `malformed`) but without the hint. Reverse before the first signed entry: just do not bump; after: re-sign every list without the type, then bump back down |

`threat-model.md` register, next free id T-93 (columns ID, STRIDE, Threat, Mitigation, Status, Decision):

| ID | STRIDE | Threat | Mitigation | Status | Decision |
|---|---|---|---|---|---|
| T-93 | T, I, E | `path` escape: `..`, symlink, junction, hard link, UNC, ADS, reserved device, case, sibling prefix, FIFO or `/proc` read, config folder read | Whitelist, segment-wise containment, run-time `realpath` and kind check, config folder by identity, root ownership check. Residual: TOCTOU between check and open, hard links (Q7), root written by another user | Planned (spec) | 153, 154 |
| T-94 | E | Option or revision injection through `path` and `ref`: leading dash, `--git-dir=`, `@{`, `a..b`, `ext::`, `HEAD:file`, a ref read as a file | No leading dash by construction (absolute path; alnum first character), no expression characters, mandatory later `--` for `ref` | Planned (spec) | 153, 155 |
| T-95 | I, D, E | `host`: SSRF and LAN scan through a name that resolves to a private address; DNS rebinding; an attacker-owned suffix; homoglyph through punycode | Closed `in=` list or LAN suffix or a bounded net, never resolution; `xn--` and numeric-looking names refused; owner warned about third-party suffixes. Residual: a name in the allowed set that is re-pointed by its DNS owner | Planned (spec) | 153, 155 |
| T-96 | E | The repository config of an allowed folder executes code when a read-only git command runs (fsmonitor, pager, textconv, diff.external) | Unchanged warning of `allowSafety.ts:31` for `git -C`; recommended `root` not written by others. NOT removed by the type | Accepted until Q3 is answered | 153 |
| T-97 | D | Old build refuses the whole document (one phase-2 entry blocks every later edit on a target not updated) | Fail closed; version 5 and the update hint; `admin allow` info line before signing | Planned (spec) | 156 |
| T-98 | S | Windows path forms that name a different object than the entry's root (short names, drive-relative, device paths, provider names) | One drive letter followed by `:/`, no `~`, `\`, `:` elsewhere; reserved names on every segment | Planned (spec) | 153 |

Rows for the compound tokens (section 3), next free numbers at 2026-12-12 (the 153-156 and T-93..98 rows above are older phase 2 drafts and keep their own numbers when decided):

| # | Decision | Status | Date | Rationale |
|---|---|---|---|---|
| 180 | Compound tokens `prefix<label:type>suffix`, types `date` and `name(slash,depth=N)`, sh and bash only; bare `path` stays refused (PHASE_2 guard); no body version bump | Built | 2026-12-12 | One signed entry for logs or pool files without a free path. Reverse: remove the compound branch of `parseAngleToken`, after re-signing every list that holds one (else that policy is `malformed` on the new build) |

| ID | STRIDE | Threat | Mitigation | Status | Decision |
|---|---|---|---|---|---|
| T-137 | T, I, E | Writes or execution under a signed root: a program given a compound token writes, links or runs a file there; a planted symlink or hard link escapes the root | Preconditions P1 to P4 (3.3), owned by the admin. Residual: not checked by code | Accepted, documented | 180 |
| T-138 | E | Glob, expansion or traversal in a compound value or fixed part (`*`, `~`, `# Typed parameters, phase 2: `path`, `host`, `ref`

**Status:** v0.2: section 3 BUILT (compound tokens, `date`, `name(slash,depth)`); the rest is still a v0.1 DRAFT, 2026-12-05, todo #81. DESIGN ONLY, nothing built, nothing decided: every "Proposal" below is open until the owner answers section 10. Extends `typed-parameters.md` (phase 1, built); its rules V1-V5, grammar, limits and "What a type cannot make safe" apply unchanged. Hard rules: `threat-model.md` section 8 (rule 3: whitelist, no regex, no wildcard).
**Evidence:** code read in `typedParams.ts`, `template.ts`, `policy.ts`, `launch.ts`, `run.ts`, `allowSafety.ts` (cited as file:line). Behaviour of git, PowerShell, cmd and ping on a target is general knowledge and NOT verified: section 9 lists what must be run on real targets before building.

## 1. Goal and non-goals

Goal: allow generically `git -C <p:path(...)> status` (bare `path` is refused: section 3 is the built alternative), `ping -c 3 <h:host(...)>`, `git log <r:ref> --` with one signed entry each.

Non-goals: a type never makes a program safe (see 7). Free text, URL, IPv6, regex, `@file`, environment variables, globbing: not in any version (`typed-parameters.md` "Not in any version").

## 2. Common rules (all three types)

- Pure grammar check in `machine-core` (`checkValue`, `typedParams.ts:292`), no I/O, imported by path by `machine-webcrypto` (one source, MACH-302). V1-V5 hold: printable ASCII, whitelist only, no leading `-`, validation on the exact string, no normalization.
- Each type has a description and sample values (`describeType`, `sampleValues`) so the pre-signing summary shows two accepted and two refused values produced by the same validator.
- Platform argument: `windows` when the target runs Windows (the target's platform, strict `windows` when unknown, as phase 1).
- Parser: the three heads move out of `PHASE_2` (`typedParams.ts:50,108`). Arguments are `key=value` pairs; unknown key, duplicate key, empty value: refused at signing with the accepted forms listed.

## 3. Compound tokens and constrained names

**Status:** BUILT (code in `template.ts` and `typedParams.ts`, imported by path by `machine-webcrypto`, MACH-302). Replaces the draft `path(root=...)`. The bare type `path` stays **FAIL / refused**: the `PHASE_2` guard of `typedParams.ts` still throws "planned for phase 2" for `path`, `host` and `ref`. Files under a root are reached by a fixed prefix, never by a free path value.

### 3.1 Compound token

A token may be `prefix<label:type>suffix`:

| Rule | Detail |
|---|---|
| placeholders | at most ONE per token (two, or `<a>-<b>`, is refused) |
| prefix | starts with `/`, FIXED_CHARS only, at least 3 non-empty segments (`/home/me/logs/`); the flag form `--flag=<...>` is unchanged and has no suffix |
| suffix | optional, FIXED_CHARS only (`.ndjson`) |
| fixed parts | no `.` or `..` segment in prefix or suffix |
| shell | `sh` and `bash` only; `cmd` and `ps` are refused with "sign it as an sh or bash entry" |
| types | `date`, `name`, `int`, `port`, `hexid`, `uuid`, `enum`; `duration` is refused; `path`, `host`, `ref` stay refused (phase 2 guard) |
| enum | a member made only of dots is refused in a compound token |
| length | `finalLength` counts prefix, maximum value and suffix |
| matching | the token equals prefix + value + suffix (no overlap); the middle goes through the type check |

### 3.2 Types added

- `date`: exactly `YYYY-MM-DD`, year 2000..2099, real calendar (`2028-02-29` ok; `2026-02-29`, `2026-13-01`, `2026-1-1`, trailing space refused).
- `name(slash,depth=N)`: `depth` 1..3, mandatory with `slash`, refused without it. Segments joined by single `/`, each follows the name rules: first character letter, digit or `_`, never a dot or `-`; `dot` keeps inner single dots only. No empty segment, no `//`, no leading or trailing `/`, at most N segments, `max` counts the whole value. On a Windows target every segment refuses reserved device names.
- Decision D-path-no-leading-dot: no segment of any `name` starts with a dot (no `.hidden`, no `..`), so a value can neither climb nor reach hidden files.

### 3.3 Preconditions of the admin (the grammar cannot check them)

| # | Precondition |
|---|---|
| P1 | No entry of any peer can create, modify or link anything under the fixed prefixes (`tee`, `cp`, `mv`, symlink or hard link creation, `tar -x`): a planted link escapes the root |
| P2 | The files under the prefix hold no secret (a value reaches any file whose name fits the grammar) |
| P3 | The machine configDir (`_secrets_`) is not under a signed prefix |
| P4 | The program is the real `ls`, `tail`, `grep` found on a scrubbed PATH (no wrapper or alias) |

### 3.4 Refusals and tests

Glob and expansion characters (`* ? [ ] { } ~ $`) are in no whitelist: a glob in a value or in a fixed part is refused. Tests (`machine-core`): `typedParams.date.test.ts`, `templateCompound.test.ts`, `policyCompound.test.ts`. NOT run: real `ls`/`tail` on a target, symlink and hard link behaviour (P1 is an admin duty, not checked by code).

## 4. `host(in=A|B|...)`, `host(suffix=S)`, `host(net=N/P)`

A bare `host` is refused at signing: `host needs in=, suffix= or net=`. Exactly one option per placeholder. The control is the option; the validator never resolves a name (pure, V4), so SSRF through a name is NOT covered (F5).

### 4.1 Grammar (value)

| Form | Whitelist |
|---|---|
| name | 1 to 253 characters of `a-z 0-9 - .`; labels of 1 to 63 characters separated by single `.`; a label starts and ends with `a-z0-9`; no `--` at positions 3-4 (blocks `xn--` punycode: homoglyph hosts); the LAST label contains at least one letter (so no `127.1`, `0x7f.1`, `2130706433`, `1.2.3`) |
| IPv4 | exactly four decimal octets, each `0` or `[1-9][0-9]{0,2}`, value 0 to 255, no sign, leading zero, hex, octal, or short form |
| not accepted | IPv6 (needs `:` and `[ ]`), trailing dot, upper case (V4: no case folding; admin writes lower case), `_`, scheme, port, userinfo, path, `@`, `%` (zone id) |

### 4.2 Options

| Option | Accepts a value when |
|---|---|
| `in=A\|B` | equal to one member; members are names or IPv4 literals under the grammar above; at most 64 members (enum limits) |
| `suffix=S` | value is `<one or more labels>.S` and S is a name with at least two labels; the bare suffix is not accepted (Proposal; Q9) |
| `net=N/P` | IPv4 literal inside the CIDR; P from 16 to 32; at signing a net that overlaps `0.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `224.0.0.0/4` or `255.255.255.255` is refused (Proposal; Q9) |

### 4.3 Must refuse

`-h`, `--help`, `-`; `127.1`, `0x7f000001`, `017700000001`, `2130706433`, `0177.0.0.1`, `1.2.3`, `256.1.1.1`, `01.2.3.4`; `[::1]`, `::1`; `evil.com@good.lan`, `good.lan#x`, `good.lan:80`, `http://good.lan`, `good.lan/x`, `good.lan.`, `Good.lan`, `a b`, `a_b.lan`, `xn--e1afmkfd.lan`, `-a.lan`, `a-.lan`, `a..lan`, label of 64 characters, name of 254 characters, non-ASCII dots (`U+3002`), NUL, controls, `evilgood.lan` against `suffix=good.lan` (needs the dot), `good.lan.evil.com`.

### 4.4 Shell interaction

Whitelist is `a-z 0-9 - .` only: nothing for any of the four shells to interpret. In `ps` a bare token of digits and dots (`1.2.3.4`) reaches a native program as a string. What the program then does with the host (ping sends ICMP; `curl`, `ssh`, `nc`, `wget` connect and may execute) is section 7: `host` is meant for `ping`, `nslookup`, `tracert`, `traceroute` and similar, and `admin allow` warns when it is used with a program that opens a data connection.

### 4.5 Posture

- `suffix=` on a domain the owner does not control hands a hostile DNS owner a way to steer a name to a private address: only use a LAN suffix or an owned domain (printed at signing).
- Observable effect of a `host` command: the target contacts that host. Allowing it lets a peer scan the target's LAN within the list. `net=` with a /16 is a scan primitive; recorded in T-95.

## 5. `ref`, `ref(max=N)`

For read-only git revisions (`git log <ref> --`, `git show <ref> --`, `git diff <ref> --`). A ref is a NAME, not a revision expression.

### 5.1 Grammar (value)

| Part | Whitelist |
|---|---|
| characters | `A-Z a-z 0-9 . _ - /` |
| first character | `A-Z a-z 0-9` (stronger than V3: no `-`, `.`, `/`, `_`) |
| length | 1 to 100 (default and maximum; `max=N` can only lower it) |
| segments (split on `/`) | non-empty; no segment starts with `.`; no segment ends with `.` or with `.lock`; no `..` anywhere; no `//`; no trailing `/` |
| Windows target | every segment also refused when it is a reserved device name (V5), because a loose ref is a file |

### 5.2 Must refuse (all are valid or dangerous in git revision syntax)

`-n1`, `--all`, `--output=x`, `--upload-pack=x`; `HEAD~1`, `HEAD^`, `@`, `@{u}`, `@{-1}`, `main@{yesterday}`, `a..b`, `a...b`, `^main`, `:/text`, `HEAD:path`, `main:file`; `ext::sh -c x`, `file:///x`, `https://x`, `user@host:x`; `a b`, `a*`, `a?`, `a[0]`, `a\b`, `a\`; `.hidden`, `a/.b`, `a.`, `x.lock`, `a/b.lock/c`, `/a`, `a/`, `a//b`, `refs/heads/` ; non-ASCII; NUL; longer than 100.

Consequences, stated: no ancestor (`~`, `^`), no range (`a..b`), no reflog (`@{`), no `rev:path`. `git log -n 20 <ref> --` uses a fixed `-n` plus an `int`. A ref that is 40 hex characters is accepted (it is in the whitelist), so is any branch name that looks like one; harmless.

### 5.3 Structural rule at signing (new)

A template holding a `ref` placeholder is refused unless a LATER token is the fixed word `--` (typed-parameters F12): without it git may read the value as a file name when both exist (`fatal: ambiguous argument` or, worse, a file is shown). The message names the fix: add a literal `--` after the ref. A ref is never allowed as the program, as a flag, or after `--`.

### 5.4 Shell interaction

`ref` characters are a subset of the `path` segment whitelist plus `/`, so the `sh`, `bash`, `cmd` and `ps` columns of 3.5 apply. Extra point for `ps` and `cmd`: the literal `--` token. Whether PowerShell passes a lone `--` to a native program unchanged is NOT verified (section 9); if it does not, `ref` entries are refused for `ps` at signing.

## 6. Wire impact: does an old build fail closed?

Yes, but at the granularity of the WHOLE policy document, not of one entry.

| Fact | Where |
|---|---|
| Types live only in the template text of a v2 body entry (`template` field); no new field, no new wire frame | `policy.ts:167-190` `readEntryText` |
| A build before this design refuses `path`, `host` or `ref`: this tree throws `TemplateError` "planned for phase 2 and is not available in this build"; a build without `PHASE_2` throws `unknown type` | `typedParams.ts:108-110`, `typedParams.ts:195` |
| `readEntryText` turns the `TemplateError` into `policy: <where> template "<text>" is refused: ...` | `policy.ts:178-186` |
| `assertPolicyBody` is called by `applyPolicy`; the throw becomes `{ ok: false, reason: 'malformed' }`: the document is not applied, version and previous lists stay unchanged | `policy.ts:296`, `policy.ts:379-385` |
| The webcrypto build uses the same `typedParams.ts` (imported by path), hence the same `PHASE_2` guard: an admin page built before this change cannot sign such an entry either | `machine-core/src/typedParams.ts` |
| The message that an old build prints names the type but NOT `machine cli update` (the hint exists only on the version-mismatch messages) | `policy.ts:314,317` against `typedParams.ts:108` |

Consequences:
- One `git log <ref> --` entry in a target's list makes every later edit of that list unappliable on a target that was not updated (not just that entry). Fail closed, but the admin sees `malformed` on the target, not on the admin machine.
- Proposal: raise the body version to 5 when a list holds a phase-2 type (`policyBodyVersion`, `policy.ts:96-100`, same mechanism as versions 3 and 4). A build that knows versions 1 to 4 then says `unsupported version 5 ... run machine cli update` (`policy.ts:313-315`) instead of an unexplained `malformed`. Cost: `v: 5` union, a body that holds only exact and phase-1 typed entries keeps `v: 1` or `2`. A policy mixing old and new entries is `v: 5` as a whole (Q1).
- Admin side: `admin allow` prints an `[info]` naming the update before the question when it signs a body above the oldest version, as phase 1 does (`typed-parameters.md` Old builds).
- Reversal after shipping: an entry with a phase-2 type, once signed and applied, is read by every newer build; removing the type from the parser makes that policy `malformed` on that build (fail closed, all of its entries lose force until re-signed). To retire a type: re-sign without those entries first, then remove the code.

### 6.1 Compound tokens: no version bump (decided)

The body version does not change: a compound token lives in the `template` text of an existing field, and a build before this change refuses it by itself, so the document is refused whole as `malformed` (fail closed). The old parser throws on `prefix<label:type>suffix` (not a whole placeholder, no `=<`), on `date` and on the options `slash` and `depth`. Cost: an old build says `malformed`, not `machine cli update`; a bump to version 5 would add the hint and stays possible (decision 156 draft). Not tested against a real old build (none available): this comes from reading the old parser.

## 7. What these types still cannot make safe

Additions to the table of `typed-parameters.md`:

| Case | Why |
|---|---|
| `git -C <path> <anything>` | the repository config of the target folder runs programs (`core.fsmonitor`, `core.pager`, `core.sshCommand`, `diff.external`, textconv, aliases, hooks of commands that write). `allowSafety.ts:31` already warns for `git -C`; `path` does NOT remove that warning. A `root` that no other user or tool writes reduces it; repos that agents or checkouts of unknown branches write are in scope of the warning |
| `git log/show/diff <ref> --` | read-only for git itself, but renders with config (pager, textconv, `diff.external`): same row as above, in a repo someone else can write |
| `git fetch/clone/pull <ref>` | `ref` is a name, not a remote; those commands write and connect: not for this type |
| `ping`, `traceroute` with a non-fixed flag set | flags stay fixed words (`-c 3`, `-n 3`); `-f` (flood) and `-s` are never placeholders |
| `curl`, `wget`, `ssh`, `nc`, `scp`, `rsync` with `host` | open a data connection and can execute or write (`typed-parameters.md` row of `-o`, `-e`): `admin allow` warns |
| a compound token whose program writes, executes or follows links under the prefix (`tee`, `cp`, `tar -x`, a script) | the grammar bounds the name, not the program: preconditions P1 to P4 of section 3.3 |
| any program given a `path` for writing (`tee`, `cp` destination, `rm`, `tar -x`) | the type validates the name, not what the program does with it; writes inside `root` are still writes |
| a `path` `file` that is a script run by the program (`node <file>`, `bash <file>`) | turns the type into code execution: warned at signing |

## 8. Tests (TDD, adversarial; extends phase 1 plan items 1, 4, 9, 11)

1. Table tests per type: every row of 3.3, 4.3, 5.2 refused with its rule name; boundaries (260, 261; 63, 64; 253, 254; 100, 101; 32, 33 segments); one accepted example per grammar branch.
2. Parser tests: missing `root=`, bare `host`, two options, unknown option, duplicate option, `ref` without a later `--`, `ref` after `--`, `path` as program or flag.
3. Real temp folders (POSIX and Windows CI): symlink out of `root`, symlinked `root`, FIFO, junction, `/var/log-evil`, same name in home and `root`, hard link (record the decision), case mismatch on macOS.
4. Wire tests: a build with `readsUpTo` below the new version refuses the body with the update hint; one with phase-1 grammar returns `malformed` naming the type; machine-webcrypto imports the same file (no copy); a policy with only phase-1 types stays at its lowest version.
5. End to end per shell (`cmd`, `ps`, `bash`, `sh`): sign, run an accepted value, run a refused value, read the audit log; with real `git`, `ping` on the target.
6. Counter test: a value refused by the run-time stage does not consume `maxCalls`.

## 9. To verify on real targets before building (not known today)

- `git -C C:/x status` under `cmd /d /v:off /s /c` and under `-EncodedCommand`; `git log HEAD --` under `ps` (does PowerShell pass `--`?).
- `ping -n 3 <host>` argument parsing on Windows; `ping -c 3` on Linux and macOS.
- `realpath` and ACL read of a root on Windows (junctions, short names, case) and macOS (case-insensitive default).
- Which git config keys a `git status` and `git log` actually execute on the git versions installed on the owner's machines.

## 10. Decision rows to append (not appended: `_index.md` and `threat-model.md` carry uncommitted edits)

`_index.md` decision log, next free number 153:

| # | Decision | Status | Date | Rationale |
|---|---|---|---|---|
| 153 | SPEC ONLY (#81, `typed-params-phase2.md`): types `path(root=R,file\|dir)`, `host(in=\|suffix=\|net=)` and `ref(max=N)` with the whitelists of sections 3-5; whitelist only, no regex, no DNS resolution, no relative path, no ref expression syntax | Proposed | 2026-12-05 | Lets common read-only commands be allowed once instead of per value. Reverse: keep the `PHASE_2` guard (`typedParams.ts:108`); nothing signed yet, no cost. After signing: see decision 156 |
| 154 | SPEC ONLY: `path` has two stages: the pure grammar and segment containment in `machine-core`, then a run-time stage on the target (`realpath`, file kind, config folder, `root` ownership) BEFORE the call counter is recorded | Proposed | 2026-12-05 | The admin machine cannot inspect a remote target's filesystem. Reverse: drop stage 2 and the type degrades to string containment (not recommended: symlink escape) |
| 155 | SPEC ONLY: `ref` is a name only (no `~ ^ @{ .. :`) and an entry holding it must have a later fixed `--`; `host` needs `in=`, `suffix=` or `net=` | Proposed | 2026-12-05 | A free ref or host cannot be bounded. Reverse: relax one rule by a new decision and a threat-model row; never by default |
| 156 | SPEC ONLY: body version 5 for lists that hold a phase-2 type (update hint on old builds); retiring a type needs a re-sign first | Proposed | 2026-12-05 | Old builds already fail closed (whole document `malformed`) but without the hint. Reverse before the first signed entry: just do not bump; after: re-sign every list without the type, then bump back down |

`threat-model.md` register, next free id T-93 (columns ID, STRIDE, Threat, Mitigation, Status, Decision):

| ID | STRIDE | Threat | Mitigation | Status | Decision |
|---|---|---|---|---|---|
| T-93 | T, I, E | `path` escape: `..`, symlink, junction, hard link, UNC, ADS, reserved device, case, sibling prefix, FIFO or `/proc` read, config folder read | Whitelist, segment-wise containment, run-time `realpath` and kind check, config folder by identity, root ownership check. Residual: TOCTOU between check and open, hard links (Q7), root written by another user | Planned (spec) | 153, 154 |
| T-94 | E | Option or revision injection through `path` and `ref`: leading dash, `--git-dir=`, `@{`, `a..b`, `ext::`, `HEAD:file`, a ref read as a file | No leading dash by construction (absolute path; alnum first character), no expression characters, mandatory later `--` for `ref` | Planned (spec) | 153, 155 |
| T-95 | I, D, E | `host`: SSRF and LAN scan through a name that resolves to a private address; DNS rebinding; an attacker-owned suffix; homoglyph through punycode | Closed `in=` list or LAN suffix or a bounded net, never resolution; `xn--` and numeric-looking names refused; owner warned about third-party suffixes. Residual: a name in the allowed set that is re-pointed by its DNS owner | Planned (spec) | 153, 155 |
| T-96 | E | The repository config of an allowed folder executes code when a read-only git command runs (fsmonitor, pager, textconv, diff.external) | Unchanged warning of `allowSafety.ts:31` for `git -C`; recommended `root` not written by others. NOT removed by the type | Accepted until Q3 is answered | 153 |
| T-97 | D | Old build refuses the whole document (one phase-2 entry blocks every later edit on a target not updated) | Fail closed; version 5 and the update hint; `admin allow` info line before signing | Planned (spec) | 156 |
| T-98 | S | Windows path forms that name a different object than the entry's root (short names, drive-relative, device paths, provider names) | One drive letter followed by `:/`, no `~`, `\`, `:` elsewhere; reserved names on every segment | Planned (spec) | 153 |

, `..`, `%2e`, `a//b`) | Whitelist only; `.` and `..` segments refused in prefix, suffix and dot-only enum members; no leading dot in a name | Mitigated (tests) | 180 |

## 11. Questions for the owner (not decided)

Irreversible or posture-changing first.

1. Wire: bump the policy body to version 5 for phase-2 types (better message on old builds, one more version to carry for ever), or stay at version 2 (no new version, unexplained `malformed` on old targets)? Retiring a type after signing is a re-sign of every list, so this is hard to undo.
2. Is `path` allowed on `cmd` and `ps` Windows entries at all, given the forward-slash-only rule (3.5) and the unverified `ps` cmdlet behaviour? Option: POSIX targets only in the first build.
3. `git -C <path> ...`: keep today's warning and still allow signing it (posture unchanged), or refuse the combination at signing? The repository config of the target folder can execute code (T-96); the type cannot prevent it.
4. May a `root` be a folder that peers or agents also write (a shared checkout)? Proposal: warn at signing and refuse at run time when the owner is another user; a same-user writer is not detectable.
5. `host` with `net=`: do we ship it? A /16 is a LAN scan primitive. Option: only `in=` and `suffix=` in the first build.
6. Refuse a `root` of `/` or a bare drive (3.2): confirm the minimum depth (proposal: at least one segment; or two on POSIX).
7. Hard links to a file outside `root`: accept the gap (documented), or check `nlink > 1` and refuse `file` values? A refusal also blocks legitimate hard-linked files.
8. Allow `\` as separator on Windows targets for `cmd` builtins? It adds a character to V2 for one platform. Proposal: no.
9. `suffix=` and `net=` exact rules: bare suffix accepted or not, minimum prefix /16, overlapping reserved ranges refused at signing: confirm or change.
10. `ref`: allow `@` (a valid git ref character, refused today for simplicity), the `a..b` range, or `~N`/`^`? Each widens what `git log` can reach (history of other branches is already reachable through any ref name). Proposal: none.
11. Case rule: case-sensitive containment on every platform (macOS and Windows users must write exact case), or case-insensitive on Windows and macOS (wider, one more way to reach an unintended folder)?
12. Existence of a gap on hold: should a refused run-time check (stage 2) be shown to the caller with its reason (helpful, but tells a caller what exists under `root`), or stay opaque as proposed?
