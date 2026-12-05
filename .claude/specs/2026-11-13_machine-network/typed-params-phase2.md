# Typed parameters, phase 2: `path`, `host`, `ref`

**Status:** v0.1 DRAFT, 2026-12-05, todo #81. DESIGN ONLY, nothing built, nothing decided: every "Proposal" below is open until the owner answers section 10. Extends `typed-parameters.md` (phase 1, built); its rules V1-V5, grammar, limits and "What a type cannot make safe" apply unchanged. Hard rules: `threat-model.md` section 8 (rule 3: whitelist, no regex, no wildcard).
**Evidence:** code read in `typedParams.ts`, `template.ts`, `policy.ts`, `launch.ts`, `run.ts`, `allowSafety.ts` (cited as file:line). Behaviour of git, PowerShell, cmd and ping on a target is general knowledge and NOT verified: section 9 lists what must be run on real targets before building.

## 1. Goal and non-goals

Goal: allow generically `git -C <p:path(...)> status`, `ping -c 3 <h:host(...)>`, `git log <r:ref> --` with one signed entry each.

Non-goals: a type never makes a program safe (see 7). Free text, URL, IPv6, regex, `@file`, environment variables, globbing: not in any version (`typed-parameters.md` "Not in any version").

## 2. Common rules (all three types)

- Pure grammar check in `machine-core` (`checkValue`, `typedParams.ts:292`), no I/O, byte-identical copy in `machine-webcrypto` (existing `typedCopies.test.ts`). V1-V5 hold: printable ASCII, whitelist only, no leading `-`, validation on the exact string, no normalization.
- Only the I/O-dependent part of `path` (section 3.4) lives outside the pure function.
- Each type has a description and sample values (`describeType`, `sampleValues`) so the pre-signing summary shows two accepted and two refused values produced by the same validator.
- Platform argument: `windows` when the target runs Windows (the target's platform, strict `windows` when unknown, as phase 1).
- Parser: the three heads move out of `PHASE_2` (`typedParams.ts:50,108`). Arguments are `key=value` pairs; unknown key, duplicate key, empty value: refused at signing with the accepted forms listed.

## 3. `path(root=R, file|dir)`

### 3.1 Grammar (value)

Platform `posix`: `/` then 1 to 32 segments joined by single `/`.
Platform `windows`: one ASCII letter, `:`, `/`, then 0 to 31 segments joined by single `/` (so `C:/` and `C:/a/b` parse; whether `C:/` itself is allowed depends on `root`).

| Part | Whitelist |
|---|---|
| segment | characters `A-Z a-z 0-9 . _ -`, 1 to 255 characters |
| whole value | at most 260 characters (`typed-parameters.md` limits row) |
| separator | `/` only; no trailing `/` |

The value is compared with `root` segment by segment, never as a string prefix: equal to `root`, or `root` + `/` + more segments (F4).

### 3.2 `root` argument

- Mandatory, same grammar as a value, written by the admin in the template; a template without `root=` is refused at signing (`path needs root=<absolute folder>: a path type without a root would allow every file`).
- Refused as `root`: `/`, a bare drive (`C:/`), `.` or `..` segments, anything outside the grammar. (Proposal; Q6.)
- Windows root is written with `/`, never `\`: `\` is not in the fixed-word charset or in V2.
- Case: segment comparison is case-sensitive on every platform. On a case-insensitive filesystem this refuses more, never less (fail closed); the message says "write the path with the exact case of `root`".

### 3.3 Must refuse

| Input | Rule |
|---|---|
| `-x`, `--git-dir=/x` | V3; also not absolute |
| `a/b`, `./a`, empty, `.` | relative: the daemon runs in the home folder, not in `root` (`run.ts:110`, F1); no relative form exists |
| `/etc/../x`, `/a/./b`, `/a/..`, `/a/...`, `/a/.hidden/..` | any segment made only of dots is refused; a segment such as `.hidden` or `a..b` stays valid (dots inside a name) but never `.` or `..` |
| `/a//b`, `/a/b/` | empty segment, trailing `/` |
| `/a b`, `/a\tb`, NUL, any control | not in the whitelist |
| `~`, `~root/x`, `$HOME/x`, `%USERPROFILE%`, `*`, `?`, `[`, `{`, `` ` ``, `$`, `;`, `&`, `\|`, `<`, `>`, `"`, `'`, `\`, `^`, `!`, `#`, `=`, `,`, `@`, `+`, `:` (POSIX) | not in the whitelist |
| non-ASCII, fullwidth, bidi, overlong UTF-8 | not in the whitelist |
| `//host/share/x`, `\\host\share`, `\\?\C:\x`, `\\.\x` | UNC and device forms: `//` is an empty segment, `\`/`?`/`.` as first segment refused |
| Windows: `/x`, `\x` | drive-relative and rooted-on-current-drive forms: refused (V3 on Windows); only `X:/...` |
| Windows: `C:x`, `C:`, `CC:/x`, `1:/x`, `Env:/PATH`, `HKLM:/x` | a drive is exactly one ASCII letter then `:/`; PowerShell provider names are longer than one letter |
| Windows: `C:/a/x:stream`, `C:/a:b` | `:` only in the drive position (NTFS alternate data streams) |
| Windows: segment `CON PRN AUX NUL COM1-9 LPT1-9`, with or without an extension (`aux.txt`) | reserved device names (V5, extended to every segment and to the part before the first `.`) |
| Windows: segment ending in `.`, or equal to `PROGRA~1` | trailing dot is stripped by Win32 (`~` is not in the whitelist) |
| longer than 260, more than 32 segments | limits |
| outside `root`, or a sibling that shares a prefix (`/var/log-evil` against `/var/log`) | segment-wise containment |

### 3.4 Run-time stage (needs I/O, not part of `checkValue`)

After the grammar and before the counter is recorded and the command launched (so a refused path never burns a `maxCalls`):

1. `realpath(value)` is inside `realpath(root)`, segment-wise; and `realpath(root)` equals `root` (a symlinked `root` is refused: fail closed, message names both).
2. `file`: `lstat` says regular file (no FIFO, socket, device, `/proc`) (F6). `dir`: directory.
3. Value is not inside the machine configuration folder (by identity: device and inode, or file id on Windows).
4. `root` is not writable by another user (POSIX: mode and owner; Windows: ACL, best effort). Refusal is loud with the fix (`chmod go-w`). The admin machine cannot check this for a remote target: it is checked on the target at run time, plus an audit warning when the policy is applied.
5. Refusal reason goes to the local audit log only; the caller sees the same `not-listed` wording as for any non-match (`typed-parameters.md` Matching).

Residual, stated not solved: time-of-check to time-of-use (a path component swapped between `realpath` and the program's `open`); needs `root` not writable by others (step 4). Hard links to a file outside `root` pass step 1: accepted gap or `nlink` check (Q7).

### 3.5 Shell interaction

| Shell | Effect |
|---|---|
| `sh`, `bash` (`launch.ts:51-52`) | no metacharacter, glob, tilde or expansion character is in the whitelist; value starts with `/`, so it is never an option |
| `cmd` (`launch.ts:41`, `/d /v:off /s /c`) | no `%`, `^`, `&`, `\|`, `<`, `>`, `!` in the whitelist. Builtins (`dir`, `type`) read `/x` as a switch: `dir C:/a` fails. Forward-slash values work only with external programs (git, node). Entries for cmd builtins cannot use `path` (Q8: allow `\` on Windows? Proposal: no) |
| `ps` (`launch.ts:15`, base64 `-EncodedCommand`) | no quoting layer. No `[ ] * ? ~ @ $ : ` outside the drive position, so no wildcard, splat, subexpression or provider path (`Env:`, `HKLM:`). Passing to a cmdlet (not a native program) is untested; the entry's program is fixed, so only native programs are in scope (section 9) |

Windows target with `sh` or `bash` entry: already refused at launch (`launch.ts:33-35`).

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
| The webcrypto copy has the same `PHASE_2` guard: an admin page built before this change cannot sign such an entry either | `machine-webcrypto/src/typedParams.ts:50,108,195` |
| The message that an old build prints names the type but NOT `machine cli update` (the hint exists only on the version-mismatch messages) | `policy.ts:314,317` against `typedParams.ts:108` |

Consequences:
- One `git log <ref> --` entry in a target's list makes every later edit of that list unappliable on a target that was not updated (not just that entry). Fail closed, but the admin sees `malformed` on the target, not on the admin machine.
- Proposal: raise the body version to 5 when a list holds a phase-2 type (`policyBodyVersion`, `policy.ts:96-100`, same mechanism as versions 3 and 4). A build that knows versions 1 to 4 then says `unsupported version 5 ... run machine cli update` (`policy.ts:313-315`) instead of an unexplained `malformed`. Cost: `v: 5` union, a body that holds only exact and phase-1 typed entries keeps `v: 1` or `2`. A policy mixing old and new entries is `v: 5` as a whole (Q1).
- Admin side: `admin allow` prints an `[info]` naming the update before the question when it signs a body above the oldest version, as phase 1 does (`typed-parameters.md` Old builds).
- Reversal after shipping: an entry with a phase-2 type, once signed and applied, is read by every newer build; removing the type from the parser makes that policy `malformed` on that build (fail closed, all of its entries lose force until re-signed). To retire a type: re-sign without those entries first, then remove the code.

## 7. What these types still cannot make safe

Additions to the table of `typed-parameters.md`:

| Case | Why |
|---|---|
| `git -C <path> <anything>` | the repository config of the target folder runs programs (`core.fsmonitor`, `core.pager`, `core.sshCommand`, `diff.external`, textconv, aliases, hooks of commands that write). `allowSafety.ts:31` already warns for `git -C`; `path` does NOT remove that warning. A `root` that no other user or tool writes reduces it; repos that agents or checkouts of unknown branches write are in scope of the warning |
| `git log/show/diff <ref> --` | read-only for git itself, but renders with config (pager, textconv, `diff.external`): same row as above, in a repo someone else can write |
| `git fetch/clone/pull <ref>` | `ref` is a name, not a remote; those commands write and connect: not for this type |
| `ping`, `traceroute` with a non-fixed flag set | flags stay fixed words (`-c 3`, `-n 3`); `-f` (flood) and `-s` are never placeholders |
| `curl`, `wget`, `ssh`, `nc`, `scp`, `rsync` with `host` | open a data connection and can execute or write (`typed-parameters.md` row of `-o`, `-e`): `admin allow` warns |
| any program given a `path` for writing (`tee`, `cp` destination, `rm`, `tar -x`) | the type validates the name, not what the program does with it; writes inside `root` are still writes |
| a `path` `file` that is a script run by the program (`node <file>`, `bash <file>`) | turns the type into code execution: warned at signing |

## 8. Tests (TDD, adversarial; extends phase 1 plan items 1, 4, 9, 11)

1. Table tests per type: every row of 3.3, 4.3, 5.2 refused with its rule name; boundaries (260, 261; 63, 64; 253, 254; 100, 101; 32, 33 segments); one accepted example per grammar branch.
2. Parser tests: missing `root=`, bare `host`, two options, unknown option, duplicate option, `ref` without a later `--`, `ref` after `--`, `path` as program or flag.
3. Real temp folders (POSIX and Windows CI): symlink out of `root`, symlinked `root`, FIFO, junction, `/var/log-evil`, same name in home and `root`, hard link (record the decision), case mismatch on macOS.
4. Wire tests: a build with `readsUpTo` below the new version refuses the body with the update hint; one with phase-1 grammar returns `malformed` naming the type; the webcrypto copy is byte-identical; a policy with only phase-1 types stays at its lowest version.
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
