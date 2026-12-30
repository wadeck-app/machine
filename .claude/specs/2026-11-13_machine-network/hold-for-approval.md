# Hold a refused request for approval (`machine run --wait`)

**Status:** v0.6, 2026-11-22 (an exhausted or expired entry is held and renewed, see "Renewal"), v0.5 (remote view, layout), decisions 80 and 81 (the wait is the default of `machine run`, see "Default and setting"; the web Deny is PIN-protected). Implemented: core (`hold.ts`, waiting list in `requests.ts`), peer service, daemon `deny`, CLI, app-module backend and Requests page (see Deviations). User request: a `run` that the target does not allow yet can wait N minutes so the owner validates in the UI while the agent keeps working, or be explicitly refused.
**Not a new right:** hold changes WHEN a refusal is answered, never WHAT is allowed. Hard rule 3 and 4 hold: the held command runs only if, after the wait, an entry signed under rule 4 matches it.

## Behaviour

| Caller | Target |
|---|---|
| `machine run <peer> -- <cmd>` (default since decision 81: waits 10 min), `--wait 10m` for another duration, `--no-wait` for the old fail-fast | no match: instead of `not-listed` at once, the request is HELD up to the wait and listed as "waiting" in `machine requests` and on the Requests page |
| nothing else to send; the connection stays open | an Allow (signed entry, any lifetime incl. `--times 1`) that matches the held command runs it at once and the caller gets the normal `result` |
| | an explicit Deny by the owner answers `refused: denied` at once, with the optional reason |
| | the deadline passes: `refused: not-listed` plus `waited 10m, nobody answered` |
| | caller disconnects: the hold is dropped and audited |

- The caller sees a progress line on stderr every 30 s: `no answer yet: waiting for approval on <machine> or still running (7 min left)` (the caller cannot tell the two apart, MACH-344). `--json` keeps stdout clean.
- Exit codes: unchanged for result; refusal by Deny and by deadline are distinct, named causes in the message.

## Default and setting (decision 81)

Waiting is the default of `machine run`. Scripts that relied on the immediate refusal now wait up to 10 min: they pass `--no-wait` (documented in README.md and getting-started.md).

| Layer (highest first) | Where | Values |
|---|---|---|
| Flags of the command | `--no-wait` (= `--on-refusal fail`), `--wait <10s..60m>` (implies `--on-refusal wait`), `--on-refusal wait|fail` | `--no-wait` with `--wait` or with `--on-refusal wait`, and `--on-refusal fail` with `--wait`, are refused before anything is sent |
| Machine setting | `<configDir>/run-defaults.json` `{"v":1,"onRefusal":"wait"|"fail","waitSeconds":10..3600}`, edited by `machine run-defaults [--on-refusal ..] [--wait ..] [--reset]` | a damaged file stops `run` (even with `--no-wait`) and `run-defaults` with the path and `machine run-defaults --reset`; `machine status` shows a `[warn]` instead |
| Built-in | machine-core `DEFAULT_ON_REFUSAL`, `DEFAULT_WAIT_SECONDS` | wait 600 s |

- The two fields resolve independently: `--on-refusal wait` uses the duration of the setting, `--wait` alone wins over a setting that says `fail`.
- Pure resolver `resolveRunWait` (machine-core `runDefaults.ts`), table-tested.
- When the wait comes from the default or the setting (not typed), the caller prints once on stderr when the target has not answered after 2 s: `no answer yet: waiting for approval on <machine> or still running, up to 10m (default; --no-wait to fail at once)` (`setting run-defaults` instead of `default` when the setting decided). A quick answer (an allowed command, an immediate refusal) prints nothing, so scripts keep a clean stderr; the wire has no "held" frame (an older caller would not understand one), so a slow allowed command also prints it.
- Older target (ignores the hold): it refuses at once; the caller keeps the warning `<peer> did not hold the request ...`, now naming whether the wait was typed, a default or the setting, and how to stop asking (`--no-wait`, `machine run-defaults --on-refusal fail`).
- Hold limits (`hold-limit-peer`, `hold-limit-machine`, 5 and 10 by default) now meet default runs: the caller's message adds to wait for the owner to answer the pending ones, or to use `--no-wait`.
- App-module: CLI-only for now (no settings page exists in the module; the machine and Requests pages are not a fit).

## Renewal (an entry that is used up or expired)

An entry whose `--times` calls are used, or whose `--for`/`--until` date passed, behaves like a command that is not allowed: with a wait (the default) the request is HELD, and the Allow of the owner RENEWS the entry. Same hold table and limits, notices, audit events (`held`, `hold-ended`), `machine requests` listing, remote Deny, progress and Requests page card. Only `--no-wait` / `--on-refusal fail` refuse at once, still as `exhausted` / `expired` with the fix.

| Piece | Behaviour |
|---|---|
| Decision | `authorize` adds `renewal` to the `expired` / `exhausted` refusal: the entry text as signed (the template of a typed entry), `typed`, `own` (own list of the peer, else default), `maxCalls`, `expiresAt`, `used`. LOCAL only: never sent to the caller (T-03, T-65) |
| Words | `renew: entry used 1 of 1 call(s)` or `renew: expired at <ISO instant>` (`renewalNote`), then the shell and the entry text; on `machine requests`, the exact command is `machine admin allow <m> --renew --shell sh --times 1 -- "<entry>"` (an expired entry says `--for <duration>`: its duration is not stored) |
| Carriers | `held` audit line (`renewal` object), `Hold.renewal`, the optional `renewal` field of the `request-notice` frame and of a `waiting` row of `requests-list` (strict parse; a malformed one is refused by name, never dropped; an older receiver rejects only the notice that carries it) |
| Allow | `nextPolicyBody(..., {kind:'allow', renew:true})` replaces the entry of the same shell and text (in the own list when `own`) in ONE admin-signed policy, even with the same limits; never a second entry; no right beyond what the admin signs (hard rule 4). `machine admin allow` / `machine policy allow` take `--renew`; without it, the same limits are `already-allowed` and other limits replace the old ones as before |
| Page | The card shows `Renewal: <note>`, the dialog and the inline form default to the previous limits (once for 1 call, N calls for N, 1 hour for an expired entry), the summary says `renews <cmd>: <old limits> -> <new limits>` |
| Counter | The key of the counter is entry + limits (+ `limits.renewals`). A renewal writes `limits.renewals` = previous + 1 (only when the entry keeps limits), so the replaced entry starts at 0 even with identical limits, and a list edit that leaves an entry alone keeps its count. A body with `renewals` is version 2: an older target refuses it with `unsupported version 2` and the update hint |
| Release | The 1 s poll (or the delivery wake-up) runs the same `authorize`: the held run proceeds as for any Allow; at the deadline the refusal keeps the cause (`exhausted`, `expired`) plus `waited 10m, nobody answered` |

## Size cap and expired entries (2026-12-06)

Every Allow with a lifetime adds an entry that stays in the policy after it expires; with enough of them the sealed document no longer fits the relay cap (seen on the real box: 16555 bytes against 16384). Fix:

| Piece | Behaviour |
|---|---|
| Pruning | `nextPolicyBody` (allow, renewal), `nextPolicyBodyMany` and `nextPolicyBodyRenewMany` drop every entry whose `limits.expiresAt` is past (`now >` it, as `authorize` reads it) from EVERY list BEFORE the size check; entries this edit writes stay; deny entries and entries not expired are never dropped; a removal (`nextPolicyBodyRemoveMany`, `--remove`) removes only what was selected. Not a widening (threat-model.md, hard rule 4). The browser twin (`machine-webcrypto` `policyEdit.ts`) does the same, proven by the parity tests |
| Count | the edit result carries `prunedExpired` and `prunedEntries` (which ones); the output stays minimal (a clean-up is not news): `machine admin allow` and `machine policy allow` print ONE line `also removed N expired entries` before the question, and name the entries (command and when it expired) only when there are 3 or fewer (no detail flag exists); the page adds `Also removed N expired entries from the policy.` to the result line (Requests table) or, on the card (inline), as its own NEUTRAL info line with the entries (command and how long ago, at most 10, then `and K more`) behind a closed `Show the N removed entries` disclosure (the amber warning line stays for real warnings such as the notice recipients). Not written in the audit log: an Allow leaves no audit line of its own on success (only the daemon's install line) |
| `--prune-expired` | `machine admin allow <machine> --prune-expired [--out <file>]` signs the policy without its expired entries and changes nothing else (`nextPolicyBodyPruneExpired`); nothing expired: nothing is signed or asked; not combinable with a command, `--remove`, `--list`, `--renew` or a lifetime |
| Still too large | `the policy has N entries (X bytes sealed, limit L): remove entries you no longer need on the Allowed page (or machine admin allow <machine> --remove --index <n>)` (`buildDocument`, core and twin) |
| Cap | 64 KiB since the relay accepts it (poc-node 7e23cc2; 4 MiB per inbox, request body 96 KiB). An older build refuses a document over 16 KiB as `too-large`: `machine cli update` on the target |

## Caller's ask (decision 96)

`machine run <machine> [--times <n> | --for <duration>|permanent] [--why <text>] -- <command>` tells the OWNER of a held request what the caller would like. It is a wish: it pre-fills the Allow and is shown as the caller's, nothing is applied without the owner's signature (T-66).

| Point | Rule |
|---|---|
| Wire | Optional `ask: { times?, for?, why? }` inside the SIGNED request body (10 keys instead of 9), same choice as the cancelled `detach` (detached-jobs.md, cancelled 2026-12-24): bound to the caller signature, not editable in transit. Older target: refuses the shape as malformed, fail closed, nothing runs; the caller adds `<m> may be too old to read what you ask: run machine cli update ON <m>, or run without them` |
| Ranges | `times` 1 to 10000; `for` `permanent` or a duration of at most 365 days (the parser of `machine admin allow`, `--for permanent` added to it); `times` and `for` never together (an entry has one lifetime); `why` printable ASCII, 1 to 200 characters. The CLI checks before any connection; the target checks again and refuses a value out of range AT ONCE (`bad-ask`, names the field and the fix), never clamps |
| Only a held request | `--no-wait` (or a setting that does not wait) with an ask is refused by the CLI: nobody would read it. A command that is already allowed runs and the ask is ignored (it must still be valid) |
| Where it goes | The hold, the `held` audit line (`ask`), the notices to the recipients (field `ask`; a recipient older than this version refuses the notice as an unknown field: update it), the `requests-list` rows, `machine requests` (`asked by the caller (<id>): 3 calls; reason given: ...`), the page card (`Requested by the caller (not your decision)`). Never in an answer to the caller |
| Pre-fill | The lifetime selector of the Allow dialog and of the inline form starts from it (1 call: once; 15m, 1h, 1d: that preset; another duration or n calls: custom; permanent), and the CLI hint becomes `machine admin allow ... --times n` or `--for d` (nothing for permanent). A reason alone pre-fills nothing. The batch Allow keeps its own default |
| Flag | permanent, 50 calls or more, or more than 7 days: a warning colour on the page and `[warn]` in the terminal, one line saying it was `asked by the caller, not decided by you`. Information only: with the admin key unlocked Allow still signs in ONE click (decision 98); the optional page switch "Safer mode: confirm risky lifetimes" (default off) adds a second click ("Confirm allow") for a flagged lifetime |
| Text | Untrusted: text nodes only on the page, `?` for any non printable character in the terminal (T-42); strict parse of every carrier, an invalid ask in an audit line is dropped, in a notice or a `requests-list` answer it is refused loudly |

## Read-only requests (decision 99)

A request whose command is recognised as read-only (`classifyReadOnly(shell, text)`, machine-core, copied into machine-webcrypto) starts from Permanent in the Allow UI; the owner can pick anything and still signs. Precedence of the starting lifetime: caller ask, renewal limits, read-only, last unflagged choice, Once.

| Point | Rule |
|---|---|
| Text | Only letters, digits, single spaces and `-_./:=,@+`, at most 512 characters and 16 words; anything else (`; & \| < > $ ( ) { } [ ] * ? ! # ~ \`, quotes, newline, tab, non-ASCII) is not recognised |
| Table | Per shell, case sensitive, no path to the command. sh/bash: `ls pwd date hostname hostnamectl uname uptime whoami id df free ps pgrep cat head tail wc journalctl systemctl loginctl systemd-inhibit ethtool ip node npm machine orch`. cmd/ps: `hostname whoami systeminfo ipconfig tasklist`, cmd only `ver`, ps only `Get-Date Get-ComputerInfo Get-Process Get-Service`. Exact forms in `readOnly.ts` |
| Paths | `cat head tail wc`: absolute, under `/sys/` or `/usr/share/` or one of a short list of `/etc` and `/proc` files; no `..`, `.`, `//`; no secret marker (`SECRET_NAME_MARKERS`). `ls df`: any absolute path without a marker |
| Never | git (repository config can run code), docker, kubectl, find, grep, sed, awk, tee, xargs, curl, wget, dd, tar, rm, mv, cp, chmod, kill, sudo, sh, bash, env, nohup, follow options, every setter |
| Where | Card select, dialog, batch bar (Permanent only when EVERY selected request is recognised, else Once). The card shows the neutral chip `read-only (recognised): permanent by default` and the matched rule in its tooltip; the chip drops "permanent by default" when a caller ask or a renewal decides the start. The table of refused commands keeps its own default |
| CLI | The hint printed for the owner is unchanged (not worth a change: it suggests the caller's flags) |

## Limits (the wait is chosen by the caller, so the target bounds it)

| Input | Limit |
|---|---|
| `--wait` | 10 s to 60 min on the CLI; the target caps it at its own maximum (default 30 min) and says so in the answer when it capped |
| held requests per peer / per machine | 5 / 10 by default (decision 93), set by the owner of the target with `machine hold-limits` (1 to 20 / 1 to 50, per machine at least per peer; file `<configDir>/hold-limits.json`, local only, never from a peer or a signed policy, T-64); separate from the 4 concurrent runs; a held request is not running |
| a held request counts as a refusal for the session cap of 20 only once, when it is finally refused |
| per-peer request rate limit | 60 `run` frames per peer per rolling minute (`MAX_RUNS_PER_PEER_PER_MINUTE`, task #75), accepted, refused or held alike, counted before any signature check; a hold is one request. Above it: `refused rate-limited` at once (the message names the limit: wait a minute, send again), counted in the session cap of 20, audited ONCE per peer per minute as `run-rate-limited` (no `refused` line per dropped request). Same sliding window and audit-once pattern as the 30 catch-ups per minute |
| listed text | the command is shown as sent (2048 characters max, already bounded) |

## Decisions (reversible)

- Hold lives on the target, in memory, per session. A daemon restart ends every hold (the caller sees the connection end, see "Restart"); nothing persists. An AUTOMATIC update never restarts the daemon while a request is held.
- The re-check after an Allow uses the same `authorize` as a fresh request: a changed policy version, an expired entry or a revoked peer is refused as usual.
- The Allow button and `machine admin allow` already sign the exact refused string; no change to what they sign. Deny is a restricting action: no signature and no passphrase (hard rule 4, "only restricting actions need no signature"), logged. The web route `POST /deny` is still `sensitive` (app-core PIN, like Allow): without it any local process that reaches the app-core port could answer the owner's held requests `denied`. The CLI `machine requests --deny` needs no PIN (local user at the terminal).
- The answer timeout of the caller becomes wait + run timeout + 30 s.
- Deny with a reason is shown to the agent: it must not contain anything secret (the owner types it; the audit log carries it). Printable ASCII, 200 characters at most, one whitelist (`checkDenyReason`) for the CLI, the daemon, the route and the page. The caller prints `refused by <machine>: denied: <reason>`, or `refused by <machine>: denied by the owner, no reason given`; the same for a Deny from the CLI, the page or another machine. The text is also the `note` of the `refused` and `hold-ended` audit lines and the cause of the `denied` rows of `machine log` (control characters of an edited log are shown as `?`).

## Front-ends

- CLI: `--wait <duration>` on `run`; `machine requests` shows state (waiting / allowed / denied / expired) and the time left; `machine requests --deny <id> [--reason <text>]` (no PIN, no passphrase).
- Web: the Requests page lists waiting requests first with a countdown, the hint prominent, buttons Allow and Deny; same data as the CLI. Deny asks the app-core PIN first (401 `elevation-required` / 403 `pin-not-set` answers carry the fix).

## Remote view (the owner is on another machine)

The held request lives on the target; the admin machine reads it with the existing `requests-list` frame, nothing else is new on the wire.

| Piece | Behaviour |
|---|---|
| Answer | `waiting` (id, peer, peerName, shell, command, since, deadline) next to `pending`; at most 16, always sent whole (groups are dropped for size first); an answer without it (older peer) reads as none |
| Authorization | unchanged: signed with the ADMIN key, own target and source, 60 s, replay cache, 30 per minute per peer, audited before the read; same data a peer already gives `machine requests` locally, no new right |
| CLI | `machine requests <machine>` and `--all` print the same layout as the local view (WAITING NOW with time left on the clock of this machine, exact allow command) |
| Allow | from the admin machine: `machine admin allow <machine> ...` signs, the relay inbox delivers, the target daemon installs it (within about 5 s while it holds a request, because its relay inbox poll runs every 5 s instead of 60 s; a failing relay still backs off), the 1 s hold poll then runs the command (test: holdRemoteAllowE2e.test.ts) |
| Page | Requests page: machine filter, held and refused requests of every trusted machine; the admin machine loads the peers on demand (PIN, then admin passphrase each time, request signed in the browser, one per peer); Allow signs for the machine of the row |
| Listing | The held requests of another machine are listed without the admin key: `requests-peek` (requests.md, decision 178), same recipients list as Deny; Allow still signs with the admin key. |
| Deny | Built from another machine (decision 85): the machine that holds the request accepts it only from a machine of its notice-recipients list, never from the requester or another peer; `machine requests <peer> --deny <id>` and the Deny button of the Requests page (no signature, no passphrase, optional reason) send it |

## Layout of `machine requests`

Header with counts, WAITING NOW, REFUSED, one aligned row per request, at most one action line per section (exact allow command for one row, template for several, `--full` gives every exact command and wraps the command), a `Notes:` footer of at most 3 lines. No line over 100 columns, ASCII only, `--json` unchanged. Note when a row uses `cmd` and the target is not known to be Windows: the caller needs `--shell sh` (`machine peer connect <m> --shell sh`). Pure code: machine-core `requestsLayout.ts`.

## Test plan (TDD)

1. Core/peerService: hold, Allow arrives, runs once; Deny; deadline; disconnect; revoke during hold; policy changes to a non-matching version; cap on holds per peer and per machine; wait above the cap is capped and said so.
2. No new right: a held command that no signed entry matches never runs, whatever the wait; a typed entry still validates values.
3. The caller answer timeout (wait + run + 30 s) and the progress lines; `--json` stdout stays one document.
4. Daemon restart ends holds with a named cause.
5. CLI and web read the same state; Deny needs no passphrase (the web Deny needs the PIN, the CLI Deny nothing); Allow needs both.

## Deviations from v0.1 (as built)

- Wire: `waitSeconds` is a field of the `run` frame next to the signed request, not part of the signed body (the channel is authenticated; an older target ignores it and refuses at once, the caller then warns that the target did not hold). No new frame: the answer carries `held: {waitSeconds, requestedSeconds, capped}` on a refusal of a held request.
- A daemon restart cannot answer `refused: not-listed (daemon restarted)`: the connection drops. The caller reports `the connection ended before the answer: the command may or may not have run ...` (wording: "Restart"); the daemon writes `daemon-started` to the audit log before its first hold, so `machine requests` stops listing earlier holds (a restart followed by no new hold leaves the old row until its deadline, 30 min at most).
- State is audit-based: `held` and `hold-ended` (outcome allowed, denied, deadline, refused, revoked, disconnected) events (a caller that disconnects frees its slot at once: the hold watches the connection and ends with `hold-ended` `disconnected`; a silent network drop with no FIN or RST is seen by TCP keepalive, see "Restart"); `machine requests` lists a hold with no end, a deadline ahead and no later `daemon-started`. The final refusal (`denied`, or `not-listed` at the deadline) is the one `refused` entry.
- The target polls every 1 s (policy, Deny, registration, deadline): an Allow runs the command within about 1 s. Reasons held: `not-listed`, `no-policy`, `expired`, `exhausted` (see "Renewal"); not held when the command is allowed under another shell, nor when its text can never be allowed (`cannot-be-allowed`, decision 123). `invalid-request` after the wait is refused as for a fresh request.
- Held limits answer `hold-limit-peer` / `hold-limit-machine` at once. `hold-limit-peer` names the limit, says the owner can change it (`machine hold-limits --per-peer <n>`) and lists the caller's own holds (short id, command cut at 60 characters) with `machine requests --deny <id>`. The daemon reads the file at start and at each admission (stat cache): a bad value is a `[warn]` in the daemon log and the built-in default applies for that value only; a per-machine value below per-peer is raised to it, with a `[warn]`. Stray message while held: `unexpected-message`, hold goes on. Bad `waitSeconds`: `bad-wait`.
- Deny: daemon command `deny` (id or unique prefix of at least 6 characters, reason printable ASCII up to 200); needs the daemon running (`no-daemon` otherwise).
- Not built: a Deny of a request held on ANOTHER machine (see "Remote view"); no end-to-end test of the 10 s deadline through the CLI (covered in the peer service tests with a fake clock).
- Fix (2026-11-21): a policy installed DURING a hold that lists the command under another shell now answers at once `refused: not-listed` with `allowedShells` and the `--shell` hint (hold-ended outcome `refused`). Before, only the first check did this, so a caller using the wrong shell (`cmd` against a Linux target, entry signed under `sh`) waited until the deadline.
- Fix (2026-11-22): an Allow whose command cannot start on the target (`cannot-run`, for example an entry with shell `sh` on a Windows target) was announced as `hold-ended allowed`, so the page showed "Released" before the refusal, or nothing it could end on. Now:
  - The audit still writes `hold-ended` `allowed` at once (the Allow did release the hold), then `accepted` and `failed` as before.
  - The notice (`request-notice-end`) and the daemon's own record (`notice-ends.json`) are sent when the shell process exists (`onStarted` of machine-exec), or when the run ends if the executor never reports a start.
  - If the command cannot start (or `busy`, `audit-unavailable` after the Allow), the announced outcome is `refused`, never `allowed`.
  - For a hold of THIS machine `notice-ends.json` and `holdProgress` also carry `reason` and `message` (printable ASCII, 300 characters max); the card ends at once with "the target allowed it but could not run it, cannot-run: <fix>".
  - Wire unchanged: the frame carries the outcome alone (older receivers reject extra fields). The page of ANOTHER machine therefore shows the generic "the target refused it after all: nothing ran"; the cause is in `machine run` of the caller and `machine log` on the target.
  - `machine run` already printed `refused by <machine>: cannot-run: <message with the fix>` (test: holdE2e.test.ts).

## Stale rows on the owner's page (decision 100)

A hold the owner's page only knows by notice can outlive the hold (lost end frame, refused notice). The Requests page marks a held one past its deadline "Expired (no end notice received)" and offers Dismiss (no PIN: it is not an action on the target); see request-notices.md, "Expired and dismissed notices".

## Commands that can never be allowed (decision 123)

A command whose text no Allow can write is NOT held: the target answers at once, with or without a wait. Before, the owner found out by clicking Allow (user bug 2026-11-29).

| Point | Rule |
|---|---|
| Check | `unallowableCommand(shell, command)` (machine-core `policyEdit.ts`) runs the checks of the Allow of an exact command (`commandTextProblem`, then `assertSignable`). Only the text is read: the admin's key and passphrase are not |
| Covered | An angle bracket text read as a typed parameter: `<name>`, an incomplete `<x:y`, a complete `<n:int(1,5)>`, the old `<...:...>` span (so `dir <C:\a >out` too). Redirections (`2>&1`, `> file`, `< in`) are allowable text (decision 121) and are still held. Empty, over 2048 characters and non printable text have the same check in the function; the target refuses them earlier as `invalid-request` |
| Answer | Ordinary refusal frame (shape unchanged, older callers print it: `refused by <m>: cannot-be-allowed: <message>`). Reason `cannot-be-allowed`, `--json` code `refused:cannot-be-allowed` (appended last). The message names the word and character of the text (cut at 40 characters), the cause, and the fix: remove the text (quoting does not hide it, the text is read as written), run a script file on the target, or send a value and ask for a typed entry |
| Not done | No hold, no hold slot, no `request-notice` to the owner (nothing for him to decide), never on the Requests page. Audit: one `refused` line (`reason`, `command`, `detail` = word and character, no payload). Checked before `input-declaration-missing` |
| When | Only a refusal that a hold would have kept (`not-listed`, `no-policy`, `expired`, `exhausted`) and not allowed under another shell. A command an entry already allows is never looked at |
| Not covered | A target older than this version still holds such a request (the caller learns at the Allow, as before): update the target. A policy that changes while a request is held cannot make its text allowable, so the held case needs no re-check |

## Restart (decision 122)

Cause of five cut requests on 2026-11-29: a held request lives in memory, and the daemon restarted after its own periodic self-update (a build every 20 to 30 min).

| Case | Behaviour |
|---|---|
| Automatic update (the daemon's check at start and every 30 min; marker `MACHINE_UPDATER_FROM_DAEMON=1`, no `UPDATER_FORCE`) | The post-update asks the daemon (`restartForUpdate`). Nothing held and nothing running: it restarts at once. Otherwise it is DEFERRED: the daemon logs `update <v> installed, restart deferred: N held request(s), M running command(s); ...`, the post-update ends with `[ok] ... restart deferred` (never an error, state `deferred`), and the daemon rechecks every 15 s (restart gate, `restartGate.ts`) |
| End of the deferral | It restarts within 15 s after the last hold and the last running command ended (log `restarting now: no held request and no running command left`), or at the cap of 70 minutes (the 60 min maximum wait plus a margin): then it restarts anyway and logs `ERROR ... restarting now with N held request(s) and M running command(s) that are cut`. A new update during a deferral keeps the first deadline |
| Manual update (`machine cli update`, `rollback`, `machine cli post-update`) | Restarts at once, as before, after `[warn] restarting the daemon now cuts N caller(s) waiting for approval (...) and M running command(s) (killed)` (nothing printed when idle) |
| Manual update run by a peer (`MACHINE_CALLER_ID` set, decision 209) | Handled like the automatic update: the run that carries the update counts as a running command, so the restart is deferred until it ended and the caller gets its exit code and output. Applies from the update that installs this change (the new post-update asks the old daemon) |
| Daemon older than this change | It has no `restartForUpdate`: the post-update says so (`[warn] ... cannot defer it`) and restarts it with the plain quit, once. Applies to the first update after this version only |
| Caller (any run that asked for a wait) | `the connection ended before the answer: the command may or may not have run (it was either running or waiting for approval); likely the target daemon restarted (a self-update does that) or its owner revoked this machine: check `machine log` on the target around <HH:MM:SS> UTC before running it again` (`machine-core` `runLog` classifies it as `connection-lost` by the prefix). The caller has no "held" frame, so it never claims that nothing ran (MACH-344: an allowed self-update restarts the target daemon) |
| Silent network drop | Both ends of a peer connection set TCP keepalive (first probe after 30 s idle, `KEEPALIVE_INITIAL_DELAY_MS`), so a router or NAT that drops the connection silently is seen by the OS and the hold is freed before its deadline. The probe interval and count after the first are the OS defaults |

- The count of held requests is `holds.list().length`, the count of running commands is the `inFlight` counter of the peer service (`running()` of the listener); both read in process.
- Not covered: `startup enable --restart-if-changed` (step a of the post-update) restarts the job through orch when the job command changed; nothing in this code defers that one (not observed in the 2026-11-29 logs, not verified).
- Security: a deferral delays the running daemon's new build, so a fix shipped in an update reaches a busy daemon up to 70 minutes later (T-76). Revocation lists and policies are not affected: they reach the daemon through the relay or the delivery frame, not through an update.
