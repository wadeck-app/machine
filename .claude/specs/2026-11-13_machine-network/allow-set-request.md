# Allow-set request: one manifest, one held request, one signature (decisions 157 to 163)

**Status:** v0.6, 2026-12-06. TARGET STATES BUILT: the target computes every entry state from its CURRENT signed policy on submit, `--status` and `requests-list`, through `authorize` (exact text: exact or typed entry, deny list, expiry, call counter) or, for a typed manifest text, the same shell and template whatever its labels (`isSameTyped`, MACH-372: the rule by which an Allow skips a duplicate; `planSetEntries` uses it too) in the list of the caller. `already-allowed`: in force with the same stdin rule as the manifest (`inputEqual`) when the set was sent (kept in `already` of `allow-sets.json`, an optional key: an older daemon refuses the file loudly); `allowed`: in force since the owner signed, after the set was stored; `different`: same text allowed with another stdin rule (the note says both rules) or under another shell; `renew-needed`: expired or out of calls (counter read on the target); else `waiting`. A set whose entries are all `already-allowed` stores nothing (`granted`). The admin plan (`planSetEntries`) follows: a typed entry covering an exact text is `already allowed`, another stdin rule is `different` and pickable; `nextPolicyBodyMany` skips entries in force (asserted). NOT verified: a real second machine; the Requests page still labels `different` as "Different shell" and does not know the stdin case (dsl-lib files, not touched). Earlier text, where it says an entry in force reads `allowed` on the target, is superseded. v0.5 follows. PARTLY BUILT: the caller to target path (slice 1), the admin side in CLI and daemon (slice 2) and the Requests page card (slice 3). Slice 3 BUILT (P2.11 of `app-module-parity.md`): one card per open set on the Requests page, own sets (in `GET /requests`: `sets`, `setsError`, counted in the tab figure) and a peer's (in `POST /requests/remote`). Each entry as it would be signed, with a checkbox; ticked by default except `renew needed` and `different shell` (named on the card); `already allowed`, `declined`, `refused` have no box. Lifetime: the caller's hints, or one for all. ONE Allow signs ONE policy in the browser (`signAndSubmitSet`, `nextPolicyBodyMany` of machine-webcrypto; a refusal names the entry; the sealed size is estimated before the passphrase); then `POST /allow-sets/resolve` (new, sensitive) marks the entries not ticked declined, through `allowSetLocal` or the new daemon command `allowSetResolveRemote`. A mark that fails after the signature is a warning with `Mark again`. Deny set = same route with `deny` and an optional reason (PIN only). A daemon without sets, an unreadable `allow-sets.json` or a peer error is one warning line with the fix. Statuses come from `planSetEntries` against the policy this machine last signed for the target. Deviations: no `GET` sets-context route (the sets ride the two existing reads, the base rides `GET /allow/:machine`); a `renew` entry is renewed by the prune of expired entries in the same signature, not by `--renew`; policy mode local is not signed on the page. NOT verified: a real daemon and a real second machine (jsdom, scenarios, fake daemon, real browser crypto only). Slice 2 BUILT: `sets` in the `requests-list` answer (`setsTotal`, `setsError`; whole sets, at most 10, each re-parsed by the strict manifest parser on the admin machine; an older admin machine ignores the field and shows nothing: said by the CLI only on a machine that knows it), the block ALLOW SETS of `machine requests <machine>`, `machine admin allow-set <machine> <set-id> (--entries <numbers or ids> | --all-entries | --deny [--reason])` (one policy through `nextPolicyBodyMany`, lifetime = the hint of the caller or `--times/--for/--until`, a missing hint without a flag refuses: never permanent by default), the frame `allow-set-resolve` (+ `allow-set-resolve-ack`, unsigned, notice recipients only, audited BEFORE the file changes: `allow-set-resolved`, `allow-set-ended` denied), the entry states `renew-needed`, `different`, `declined`, the set state `denied` and exit 5 of `--wait`, a decided set (every entry allowed or declined) takes no slot and ends `--wait` with 4 at once, the local path when the admin machine is the target (daemon command `allowSetLocal`). NOT BUILT in slice 2: the Requests page card and its browser signing; `machine requests` WITHOUT a machine does not list the local sets (use `machine admin allow-set <this machine> ...` after `machine requests <this machine>` is not possible: the id is read from the caller's `--status` or the audit log); `--renew` and `--list`-style review inside `allow-set`; the `allow-set-notice` reader. Deviations of slice 2: the passphrase is asked BEFORE the y/N for another machine (the read of its sets is admin-signed, the same unlock signs the policy); an entry not picked is marked declined only after the policy was delivered (a failure to mark is exit 1, the policy stays signed); a re-sent manifest after a Deny or a decision starts a NEW set. Slice 1 text follows. PARTLY BUILT (slice 1): the caller to target path. BUILT: `manifest.ts` and `machine batch-allow --check` (offline); `allowSet.ts` in machine-core (digest, frames `allow-set-request` / `-ack` / `-withdraw`, summary notice, store logic, pure decisions); the target handler in `peerService.ts` (store in `<configDir>/allow-sets.json`, ack with the state of every entry, notice to the recipients once per new set, `--status` from the store, withdraw of the caller's own set); `machine batch-allow <m> --manifest ... [--status | --withdraw <id>] [--ttl] [--why] [--wait]` really sends. NOT BUILT in slice 1 (built in slice 2, see above): the admin side; still NOT BUILT: the recipient side of `allow-set-notice` (an older or current recipient answers `unknown-message`: audited `notice-undelivered`, never marked outdated), `allow-set-notice-end`, the page, typed phase 2 types (`path host ref`, refused at build), the per-entry state `already-allowed` on the target (built in v0.6, see the head of this line). Deviations: the request body carries `mode` (`submit` | `status`) and an optional `why`; withdraw has its own domain `machine/allow-set-withdraw/v1`; rate limit 30 per minute per peer (not 60 shared with `run`); stored sets bounded to 50 (closed ones make room, kept 7 days) on top of 3 open per peer and 10 per machine; per-entry states of this slice are `waiting allowed refused withdrawn expired`, set states `open granted partial withdrawn expired`; the digest covers (shell, text, lifetime and stdin hints), sorted, not the display data; (superseded by v0.6: an entry in force when the set is sent reads `already-allowed`); if every entry is already allowed nothing is stored (no set id); `--wait` exits 0 granted, 4 partly, 5 denied by the owner, 6 expired, 7 withdrawn, 8 nothing. Original text: SPEC, user request 2026-12-06. User request 2026-12-06: a tool (task, queue, flow wrappers, or a human) asks for the whole SET of commands it needs in one request, instead of one held request per call.
**Not a new right:** a manifest grants nothing and runs nothing. Only an admin-signed policy (hard rule 4) adds entries; hard rule 3 is untouched (the run of a command is still decided by an entry of the signed list). The set is information that pre-fills the Allow, like the caller's ask (decision 96, T-66).
Read first: `threat-model.md` hard rules 3, 4, 8, 11; `hold-for-approval.md`; `typed-parameters.md`; `stdin-input.md`; `request-notices.md`.

## Facts the design rests on (checked in code, 2026-12-06)

| Fact | Where |
|---|---|
| One signature for many entries already exists: `nextPolicyBodyMany` (skips already-allowed and duplicates, throws on a refused grammar so nothing is signed, caps the list) | `policyEdit.ts:308` |
| Policy list cap 500 entries by default (explicit 501 to 1000, decision 203); deny list cap 50 | `policy.ts:140`, `policyEdit.ts:288`; `policy.ts:74` |
| Sealed document cap 64 KiB (`MAX_DOCUMENT_BYTES`); the size is estimated BEFORE the passphrase | `document.ts:29`, `policyBudget.ts` (`checkPolicySize`, warning from 80 percent) |
| Other 50s: held requests per machine setting (max 50), `requests-list` answer holds at most 50 waiting rows | `hold.ts:21`, `requestsList.ts:26` |
| Frame limit 1 MiB; `request-notice` frame 4 KiB, 200 stored notices, 30 per minute per sender | `channel.ts:11`, `requestNotice.ts:12-17` |
| An unknown frame type is refused `unknown-message` by an older build (callers already map it to "update the target") | `peerService.ts:896`, `denyRemote.ts:47`, `directDelivery.ts:106` |
| Types of a typed entry: `enum int duration name(dot) port hexid uuid`; fixed words `[A-Za-z0-9._/:@+-]` (no `@` on `ps`); a placeholder is a whole token or follows a prefix ending `=`; at most 8 placeholders, 2048 characters | `typedParams.ts`, `template.ts:19,158`, `typed-parameters.md` "Entry grammar" |
| No free-text type exists and none may be added (whitelist rule, user 2026-11-21); phase 2 types `path host ref` are spec only | `typed-parameters.md`, `typed-params-phase2.md` |
| `unallowableCommand(shell, text)` runs the checks of an Allow without any key | `policyEdit.ts:122` |
| Caller wishes already exist: `ask {times, for, why}` and `inputDecl` (stdin rule), both display data that pre-fill the Allow | `callerAsk.ts`, `inputDeclaration.ts` |
| `genericReadOnly.ts` proposes a typed template for ONE recognised read-only command; it only proposes | `genericReadOnly.ts` |

## Flow

1. The tool prints a manifest (`<tool> remote manifest`). The caller runs `<tool> remote manifest | machine batch-allow <target> --manifest -`.
2. The caller CLI validates the manifest locally (same code as the target and the admin), resolves the shell of each entry, signs ONE `allow-set-request` frame, sends it to the target.
3. The target verifies, stores the set (not a run, no connection is held), answers `allow-set-ack` with the state of every entry, notifies the notice recipients.
4. The admin sees ONE card (page) or ONE block (`machine requests <target>`), each entry exactly as it would be signed, a checkbox per entry. Allow signs ONE policy (`nextPolicyBodyMany`) for the chosen subset.
5. The policy is delivered as today (relay inbox, 5 s poll while a request is waiting). The caller reads the result per entry by sending the same manifest again (`--status`, idempotent).

## Manifest format (v1)

JSON, UTF-8, at most 64 KiB, strict: unknown key, duplicate key, wrong type or a value out of range is refused at build with the key path and the fix. Never loaded with a permissive parser; canonical form (`canonical.ts`) is what the digest covers.

```
{ "v": 1,
  "name": "task remote",            // display only, 1-60 printable ASCII
  "tool": "task 2026.12.1",         // display only, 1-60 printable ASCII, optional
  "entries": [
    { "id": "flow-status",          // display only, [a-z0-9-]{1,40}, unique in the manifest
      "shell": "sh",                // optional: default = the shell of the connection to the target (decision 71)
      "text": "flow status",        // the exact command or the typed template, as it would be signed
      "why": "list the flows",      // display only, printable ASCII, 1-200
      "times": 50,                  // lifetime hint, one of times | for, never both; absent = no hint
      "for": "30d",                 // "permanent" or a duration of at most 365 days (callerAsk rules)
      "stdin": { "format": "json", "chars": ["letters","digits","space","punct"], "max": "64k",
                 "fields": [ { "key": "id", "type": { "kind": "uuid" } },
                             { "key": "note", "type": { "kind": "text", "max": 200 }, "optional": true } ] } },
    { "id": "flow-show", "text": "flow show <flowId:name> --json" }
  ] }
```

| Rule | Value | Why |
|---|---|---|
| Entries | 1 to 50 | the same 50 as the other per-machine bounds (hold setting, deny list, waiting rows); far under the list cap of 500; the sealed 64 KiB cap is the real bound (see "Authorization") |
| `text` | at most 512 characters (policy allows 2048) | 50 entries of 2048 could never be signed under 64 KiB; a larger text is refused with the fix "allow the exact command from the Allow page" |
| `name`, `tool`, `id`, `why` | DISPLAY DATA ONLY | never parsed by a rule, never part of what is signed, never an identifier of an entry in the policy; text nodes only on the page, `?` for non printable in a terminal (T-42) |
| Identity of an entry | `(shell, text)` | what the policy stores; the manifest `id` is used only to say "entry flow-show" in messages |
| Lifetime and stdin | the existing grammar | `times` 1 to `MAX_TIMES`, `for` as `callerAsk.ts`, `stdin` as `parseInputDeclaration`; a hint, the admin edits it |
| Digest | SHA-256 of the canonical manifest AFTER shell resolution | shown short (12 hex) on the card and in the CLI, equals across callers that send the same set |

`stdin.fields` (optional, `format: json` only): closed field list, same shape as the signed `input.fields` (`inputFields.ts`), signed with the entry and part of the digest.

| Case | Behaviour |
|---|---|
| `type.kind` | `enum` (`values`), `int` (`min`, `max`), `text` (`max`), `list` (`max`, `fields`, one level), `name`, `uuid`, `hexid`, `duration`, `port` |
| Target or admin on a build without it | refuses the manifest (unknown key `stdin.fields`): update it |
| Held or refused request whose declaration has fields | no `machine admin allow` command is printed (no flag says a list): sign from the Requests page or a manifest |
| Allow of an input without fields over an entry with fields (renewal included) | refused, whole-policy path (CLI and page); remove the entry first to widen it |
| `machine admin allow --stdin` on another machine | never a convergent op (it would replace the entry unread): goes as a whole policy on a read, so the refusal above applies |
| NOT covered | a target accepts an allow op without this check: an older admin CLI still opens a strict entry with `--stdin` |
| Display | `stdin-input.md`, "Field lists on screen" |

Build refusals (the same function runs in the tool's helper, the caller CLI, the target and the admin; every refusal names the entry id, the token and the fix):

| Text | Refused with |
|---|---|
| `-i k=v`, `--set k=v` | token `k=v`: `=` is not a fixed-word character and no type accepts it. Fix: allow the exact entry for each value the tool really uses, or let the tool take the value as `--set=<v:name>` (a flag prefix ending `=` then one placeholder) |
| `id@x.y.z` as a value | no type accepts `@`. As a fixed word it is accepted on `sh`, `bash`, `cmd`, refused on `ps`. Fix: fixed word if the value never changes, else the exact entry |
| `<t:text>`, `<x:string>`, any unknown type | `unknown type "text"`: free text is never a type. Fix: one of `enum int duration name port hexid uuid`, or an exact entry |
| `path`, `host`, `ref` | refused until phase 2 ships (`typed-params-phase2.md`); the message says "not built yet" and offers the exact entry |
| redirection, pipe, `;`, quotes in a typed text | already refused by the grammar (fixed-word whitelist); an exact entry with them is accepted by the grammar and flagged `shell syntax` on the card (decision 121 behaviour, unchanged) |
| a text `unallowableCommand` refuses | refused at once (decision 123), the same words as `machine run` |
| duplicate `(shell, text)` | refused: say which two ids |
| a `ps` text with `@` in a fixed word | refused as by `template.ts:158` |

The tool author runs `machine batch-allow --manifest <file> --check` (no connection, exit 0 or the refusals) in the tool's own tests.

## Submit: CLI

```
machine batch-allow <machine> --manifest <file|-> [--shell <sh|bash|cmd|ps>] [--ttl <10m..7d>] [--why <text>] [--wait <duration>] [--check] [--json]
machine batch-allow <machine> --manifest <file|-> --status        # same frame, no new set: the state of every entry
machine batch-allow --withdraw <set-id> <machine>                 # the caller withdraws its own set (restricting, no signature)
```

- `--shell` fixes the default for entries without `shell`; without it and without a shell for the peer, the command stops before any connection and names `machine peer connect <m> --shell <s>`.
- `--ttl` is how long the target keeps the set pending (default 24 h, bounded 10 min to 7 days). Without `--wait` the command prints the set id, the digest, the per-entry state and exits 0 (it submitted; it did not get rights). With `--wait` it polls the same frame every 5 s, prints a progress line every 30 s on stderr, exits 0 only when every entry is `allowed`, and distinct non-zero codes for partial, denied, expired, withdrawn (each message names the cause and the next command).
- stdout is clean with `--json` (one document with the entries and their states).
- Idempotence: the target keys a set by `(caller, digest)`: the same manifest from the same caller is the SAME set (an open one is returned, not duplicated; a closed one starts a new set only if some entry is not `allowed`). The frame id is only the request id (replay cache).
- Tool helper (owned by each tool's repo, not by `machine`): `<tool> remote manifest` prints the JSON to stdout, nothing else; `machine` never executes a tool to get the manifest (no `--from-command`). A tool may also install a one-liner `<tool> remote batch-allow <machine>` that is just the pipe above.

## Wire

Decision: NEW frames, not an extension of `run` and not an extension of `request-notice`.

| Frame | Direction | Content | Auth |
|---|---|---|---|
| `allow-set-request` | caller to target | signed body `{v:1, id, nonce, source, target, ttl, manifest, issuedAt, expiresAt}` with domain `machine/allow-set/v1` and the caller key, 60 s life, replay cache, same checks as `verifyRequest` | authenticated peer session, `source` equals the session peer, 60 per minute per peer shared with `run` (counted before any signature check) |
| `allow-set-ack` | target to caller | `{id, digest, state, expiresAt, entries:[{index, state, note?}]}` or the usual `refused` | answer on the same session |
| `allow-set-withdraw` | caller to target | signed `{id, ...}`, only by the caller that made the set | same |
| `allow-set-notice`, `allow-set-notice-end` | target to notice recipients | summary only: id, digest, name (60), count, peer, peerName, deadline, ts; end: `granted`, `partial`, `denied`, `expired`, `withdrawn` | same rules as `request-notice` (information only, 30 per minute per sender) |
| `requests-list` answer | target to admin | new optional `sets` array (at most 10 sets, whole or not at all) with the manifest entries; read stays signed with the ADMIN key, 60 s | unchanged (decision 74) |
| `allow-set-resolve` | admin machine to target | unsigned, only from a machine of the notice-recipients list (as the remote Deny, decision 85): `{id, declined:[index...], outcome}` | restricting only: it can mark entries declined or end the set, never add a right |

Why new frames:
- `run` has 9 to 12 signed keys and a connection held for a command; a set has no command and must outlive the connection. Overloading it would let a decoder confuse "run" with "ask".
- `request-notice` is 4 KiB strict with fixed fields; 50 entries do not fit and an unknown field already makes an older recipient refuse the frame.
- An older target answers `unknown-message`: the caller prints `<m> does not understand allow sets: run machine cli update on <m>` (same mapping as `denyRemote.ts`). Nothing is dropped, nothing falls back to one held request per entry. The summary notice to an older recipient is refused loudly the same way (`notice-undelivered` in the audit log, with the cause).
- To verify in the first slice, by a failing test: how a build of the admin machine that predates `sets` reads a `requests-list` answer that holds it (strict parse refuses it by name: then the page shows "update this machine"; if it ignores it, the set is invisible there and the CLI must say so).

Storage on the target: `<configDir>/allow-sets.json` (0600, no secret in it, hard rule 8) holds pending sets and their per-entry declined marks; audit lines `allow-set-requested` (digest, count, name), `allow-set-ended` (outcome). A set does not live in the in-memory hold table: it must survive a daemon restart (a restart ends holds, hold-for-approval.md "Restart"; a set has no waiting connection). Limits: 3 pending sets per peer, 10 per machine, 50 entries each, 64 KiB per manifest; above: `refused allow-set-limit-peer|machine` naming the owner's way to clear them (`machine requests --deny-set <id>`).

## Authorization

- The rule never comes from the payload. The target stores text; the admin machine re-parses EVERY entry itself (`parseTemplate`, `unallowableCommand`, `parseInputDeclaration`), shows `canonicalEntry` as it would be signed, and signs what it parsed, never a field the target computed.
- Allow is the existing signing path: the CLI `machine admin allow-set <machine> <set-id-prefix> [--only 1,3,5 | --except 2,4] [--for <d> | --times <n> | --permanent]` and the page, both calling `nextPolicyBodyMany` (copy in `machine-webcrypto`, kept identical by the existing equality test). One passphrase, one policy version, compare-and-set on the base version (hard rule 4, decision 27).
- A lifetime chosen by the admin applies to all selected entries unless an entry keeps its own hint; the hint is a default, never applied silently (the summary line says `lifetime from the manifest: 30d` or `chosen by you`). Flags `permanent`, 50 calls or more, more than 7 days stay `asked by the caller, not decided by you` (decision 96 colours).
- Size: before the passphrase, `checkPolicySize` runs on the resulting body. Over the cap: refuse with the numbers and the fix (`select fewer entries`, `remove entries first`, `machine allowed <m>`), never trim silently. From 80 percent a warning. 50 entries of typical size (60 to 120 bytes each) stay well under the cap, but only the estimate decides, not this sentence.
- Policy mode `local` (decision 68): decided ON the machine that holds the set, see "Policy mode local" below (decisions 199, 200).
- A manifest cannot widen a standing right: an entry whose `(shell, text)` is already allowed with the same limits is `already-allowed`, skipped, not duplicated; one with other limits is a renewal only when the admin chose it (`--renew`), as for a single Allow. Nothing is ever replaced by a set unless the admin signed that.
- Deny or ignore: Deny of a set is restricting (no signature, no passphrase, web behind the PIN as decision 81), ends the set `denied` with the optional reason (`checkDenyReason`).
- A set from a revoked or untrusted peer is refused at the session; revocation during the pending time ends the set `revoked` and the card says so.

## Result per entry

States returned to the caller and shown to the admin, derived from the CURRENT policy of the target plus the declined marks (never stored as a promise):

| State | Meaning |
|---|---|
| `pending` | no signed entry covers it, set open |
| `allowed` | an entry with the same `(shell, text)` is in force (limits shown: `3 of 50 used`, `until <date>`) |
| `already-allowed` | at submit time it was already allowed; no new signature needed |
| `renew-needed` | the entry exists but is `exhausted` or `expired` (hold-for-approval.md "Renewal") |
| `declined` | the admin excluded it (`allow-set-resolve`) |
| `refused` | cannot be allowed (grammar or `unallowableCommand`), or the policy was too large for it; the note names the fix |
| `different` | an entry with the same text exists under ANOTHER shell: the note names `allowedShells` as `refused: not-listed` does |

Set outcomes: `granted` (every entry allowed or already-allowed), `partial`, `denied`, `expired`, `withdrawn`, `revoked`. The card, `machine requests`, `machine log` and the caller each print the same table.

## Expiry and renewal

- A pending set ends `expired` at its ttl with an audit line and a `request-notice-end`-like `allow-set-notice-end`; nothing is granted by expiry.
- Entries keep their own lifetimes once signed. A tool whose entry ran out simply re-sends its manifest: the set reopens with those entries `renew-needed`, and one Allow renews them in one signature (`nextPolicyBodyRenewMany`, `renewals` counter, policy body version 2). A `machine run` of one used-up entry still follows the ordinary held-renewal path.
- A tool may send its manifest at install time and at each start with `--ttl`; the owner is never asked twice for what is `allowed` (idempotence above).

## Relation to typed templates, exact entries and the read-only proposal

- A manifest entry is already the thing to sign: a typed template or an exact command. The set never infers a template from observed calls.
- `genericReadOnly.ts` is not applied automatically to manifest entries: it would sign a text other than the one submitted. On the page, an exact entry that `classifyReadOnly` recognises gets the same "use the generic form" toggle as a single card (preview of accepted and refused lines, switch back to the exact text). Default lifetime precedence adds the manifest hint: caller hint (manifest or ask), renewal, read-only, last unflagged choice, Once.
- A tool author who wants fewer entries writes the typed template in the manifest; `--check` shows the accepted and refused samples (`templateExamples`) so the author sees what the template covers.
- Phase 2 types join the manifest when they ship; until then they are refused at build.

## Admin front-ends

| Surface | Content |
|---|---|
| `machine requests <m>` | block `ALLOW SETS` after WAITING NOW: set id, name, tool, caller, digest, age and time left, one line per entry (`n. [sh] text  lifetime  flags`), the exact command `machine admin allow-set <m> <id> ...`; ASCII, 100 columns, `--json` unchanged plus `sets` |
| `machine admin allow-set` | prints the same table, the policy size line, the summary (`adds 7, already allowed 2, renews 1`), asks the passphrase (stdin or prompt, never argument) |
| Requests page (phase 3) | ONE card per set: header (name, tool, caller, digest, countdown), table of entries with a checkbox (all on by default, none for a flagged entry? see open question 3), exact text, shell, lifetime hint, flags, per-entry result after the signature; actions Allow selected, Deny set; same PIN and unlock rules as the other Allow |
| Notices | the summary frame makes the card appear without the passphrase; the content is loaded with the admin-signed `requests-list` (the card says `reported by <machine>, not verified live` until then) |
| Allowed page, `machine allowed` | unchanged: entries show up as ordinary entries; no link to a set is stored in the policy |

## Policy mode local (MACH-168, decisions 199, 200)

A target in mode `local` accepts and stores a set exactly like any other (no mode check in `peerService`); verified by `batchAllowLocalModeE2e.test.ts`. An admin signature is not honored there (T-38 (d)), so the set is decided on that machine:

| Command (on the machine that holds the set) | Effect |
|---|---|
| `machine policy allow-set <id> (--entries \| --all-entries) [--aliases] [--times \| --for \| --until]` | Same review screen as `admin allow-set` (shared `setReviewScreen`), y/N, ONE local passphrase, ONE policy signed with the local key (`signPolicy(..., 'local')`), installed here; entries not picked are marked declined through the daemon local op. Refused with the fix when the machine is in mode `admin` |
| `machine policy deny-set <id> [--reason]` | Restricting: no key, no passphrase. Resolved by the local op `allowSetLocal`, which needs no notice-recipients list (only the holder resolves its own set) |

- Network-wide install (MACH-282, `adminAllowSetAll.ts`): `machine admin allow-set-all --manifest <file|-> [--alias-defs <file|->] [--machines a,b] [--for | --times | --until] [--check]` allows the whole manifest on several machines with ONE passphrase and ONE review table naming every machine and what changes on it, then signs ONE policy body per machine on its own base (own compare-and-set, delivered as `admin allow-set` does). No set is stored on the targets. `--alias-defs` is JSON `{ "<machine>": [ { "name", "text" } ] }`: per-machine alias definitions replacing the manifest `aliases`, so the entries are the same everywhere and each program path is local; an unknown machine name is an error, a machine using an alias with no definition is skipped before the passphrase. `--check` signs nothing. Machines in mode local or unreadable are skipped with the fix. Exit code: 0 when every machine is installed, queued, already allowed or skipped BY DESIGN (policy mode local: the `[skip]` line names the machine and the fix, the JSON row carries `byDesign: true`), so a normal network with a local machine is not a failure; 1 for a failed delivery, an unreadable or refused machine, or failed message rights. The Git Bash path guard (`msysGuard`) runs ONCE on the manifest entries for the whole command (they are the same on every machine), before the passphrase, even when the first machine is skipped.
  - Changing or dropping signed aliases (MACH-292), same passphrase and same signed body as the entries: `--replace-alias <name>` (repeatable) makes the definition of that alias (manifest or `--alias-defs`) REPLACE the signed text on each machine that has it; without the flag a changed text stays refused. `--drop-alias <name>` (repeatable) removes the alias and every entry that uses it (default and own lists) on each machine that has it. Both reuse the `cmd-alias set | rm` editor (`rewriteAliases`), so the review shows per machine old and new text in full, every entry that uses a replaced alias before and after, and every dropped alias with its dropped entries; `--check` shows the same. Replacement widens, so it exists only behind the explicit flag and the admin signature (hard rule 4). Refusals, all with the fix: a name given to both flags; a `--replace-alias` name no machine defines (before the passphrase); a `--drop-alias` name that no policy held here defines (before the passphrase and the reads; the fix names `admin policy refresh` when the copy is old) or that no machine read holds (after the read, before any signature); an alias used by a block (removing a block widens: remove it first); a manifest whose entries use a dropped alias (that machine is skipped).
  - Message rights in the same request (MACH-296): `--message-right <topic>:<origin>:<receiver>` (repeatable, ADD only; removal stays `admin message-rights remove`) signs the network-wide message-rights document with the SAME passphrase as the policies. `--manifest` becomes optional: alone, `--message-right` signs only the rights (`--machines`, `--alias-defs`, `--replace-alias`, `--drop-alias` and the lifetime flags are then refused, they would do nothing). The current document is read and verified before the passphrase (a file that does not verify stops the command with the fix); the new one keeps every existing right and follows the serial rule of `message-rights`. The review adds a table (topic, origin, receiver, new or already present); `--check` shows it and signs nothing; a request where every right is already signed asks nothing. After the one y/N: policies, then rights, through the shared `signAndSendMessageRights`. A failed signing is never silent: a `Signed: ... Not signed or not delivered: ...` line, and for the rights the command that finishes (`machine admin allow-set-all --message-right ...`, no manifest needed). Exit 1 when the rights failed.
  - Confirmation (MACH-309, `confirmYes.ts`, shared with `allow`, `allow-set`, `block` and the unread `allow`): before the question `[info] reading <machine>...` is printed per machine and `[info] Do not press Enter yet: the question comes next.`; an empty answer is asked again (hint `Type y then Enter to sign, n then Enter to cancel.`, 3 empty answers fail), another text is asked again once, only y/yes signs, n/no prints `[info] cancelled: nothing was signed or sent`. Cause of the 2026-12-27 abort (an Enter typed ahead answering the question) is plausible, not proven.
- Admin side (decision 200): `admin allow | block | cmd-alias | allow-set` refuse a target KNOWN to be local before the passphrase, warn when its mode is unknown. The mode is what the peer reported in a `requests-list` answer, kept in `peer-modes.json` (display data, T-168). `admin allow-set` reads the set first (one passphrase), so for it a still-unknown mode is settled by that answer before anything is signed. R2 of `policy-mode-exposure.md` (signed record v2) will replace the record.
- Caller side: the set acknowledgement is a strict frame (unknown field refused), so it does NOT carry the target mode; the caller texts (`ADMIN_VIEW`, `machine help batch-allow`) name both places.
- Not built: browser approval (P2.7); the page text says it is CLI-only for now. Signing a local policy (`policy allow | block | cmd-alias | allow-set`) writes the same `admin-policy-signed` audit line as the admin commands (`via: cli`, `delivery: installed`, target = this machine, counts only); a line that cannot be written is a `[warn]`, the policy stays installed.

## Limits

| Input | Limit |
|---|---|
| manifest | 64 KiB, 50 entries, text 512, `why` 200, name 60 |
| sets pending | 3 per peer, 10 per machine, ttl 10 min to 7 days (default 24 h) |
| submissions | share the 60 frames per minute per peer of `run`; `--status` polls count; one audit line per minute when exceeded (pattern of `run-rate-limited`) |
| `sets` in `requests-list` | 10 sets whole or none (50 entries x 512 = 25 KiB per set, under the 1 MiB frame) |
| notices | 30 per minute per sender, existing |

## Threat model rows and decisions

Rows T-99 to T-104 (T-93 to T-98 are reserved by `typed-params-phase2.md`), decisions 157 to 163 (153 to 156 are reserved by the same file); both appended to `threat-model.md` and `_index.md` in this change.

## Phasing

| Phase | Content | Needs |
|---|---|---|
| 1 CLI only (BUILT: `manifest.ts`, `--check`, `allowSet.ts`, frames, target handler, `batch-allow` send / `--status` / `--withdraw` / `--wait`; BUILT in slice 2: `machine requests` block, `machine admin allow-set`, audit `allow-set-resolved` and `allow-set-ended` for a Deny) | `manifest.ts` (parse, build refusals, digest), `allowSet.ts` (state per entry, store, limits), frames `allow-set-request` / `-ack` / `-withdraw`, `batch-allow` (`--check`, `--status`, `--wait`), `machine requests` block, `machine admin allow-set` (local or remote admin), audit lines | nothing new on the page; works with a local admin or a remote admin by CLI |
| 2 (BUILT except the notice reader: `sets` in `requests-list`, `allow-set-resolve`, Deny of a set; recipient side of `allow-set-notice` BUILT 2026-12-22 (MACH-145): acknowledged and audited `allow-set-notice`, nothing stored; `allow-set-notice-end` still NOT built) | `sets` in `requests-list`, notices and `allow-set-resolve`, Deny set from another machine | phase 1 |
| 3 (BUILT, see the Status line: card, browser signing of the ticked subset, resolve route, 5 scenarios `requests-set-*`; not exercised against a real daemon) | Requests page card with per-entry checkboxes, browser signing (webcrypto copy of manifest and `nextPolicyBodyMany`), scenario for the dev server | phase 2; `npm run check:layout` before the page change |
| 4 | Link from a held `run` to the pending set that holds its command; a tool-side `remote manifest` in task, queue, flow (their repos, their owners) | phase 1 |

Not part of any phase: running a tool to get its manifest, signing a manifest by the tool, automatic Allow of a set, a "trusted tool" list that skips the card.

## TDD plan (tests first, in this order)

1. `manifest.test.ts`: strict parse (unknown key, duplicate key, types, ranges, every cap one over), canonical digest stable under key order, shell resolution, each refusal row above (including `-i k=v`, `id@x.y.z` on `ps`, `<t:text>`, phase 2 types) with the exact fix text; display fields never change the digest of the signed entries (two manifests with other names and ids have the same entry set).
2. `allowSet.test.ts`: per-entry state table against a policy (pending, allowed, already-allowed, renew-needed, different shell, declined); idempotent id; limits per peer and machine; withdraw only by the author.
3. Sign-subset: `nextPolicyBodyMany` over a chosen subset gives one version, base+1; a refused entry anywhere signs nothing; over the 64 KiB estimate refuses before the passphrase with the numbers; list over its cap (500 by default) refused; stale base refused.
4. No new right: a set never changes `authorize`; a command in a pending set is still `not-listed`; a forged or edited stored set never produces a body the admin did not display (the signed entries equal the displayed ones, property test).
5. peerService: valid frame, replay, wrong target, wrong source, bad signature, expired, flood (rate limit before verification), older-build `unknown-message` mapped to the update hint, restart keeps the set, revoked peer ends it.
6. CLI: `--check` without network, stdout clean in `--json`, `--wait` exit codes, passphrase never in argv or env (hard rule 8), the pipe from a fake tool.
7. Phase 2: notice frames strict, summary only, the older-recipient failure is loud; `sets` answer bounded; resolve only from a recipient.
8. Phase 3: page card in jsdom plus `check:layout` on the real dev server; the signed bytes of the browser equal the core's for the same subset.

## Open questions (security posture or irreversible: NOT decided)

1. Wire is for ever: new frame types `allow-set-*` (this spec) versus extending `run`/`request-notice`; once shipped, old and new builds must both be carried. Confirm the new frames.
2. May ANY registered peer submit a set (this spec: yes, like it may be held today), or only peers the owner marked as tool hosts? A wider list of submitters increases the pending-set flood surface (T-100); a narrower one adds a per-peer setting to maintain.
3. Default selection on the card: all entries checked (one click for a tool's whole set) or none (every entry a conscious tick)? An all-checked default plus a persistent wrapper makes "Allow all" the habit; flags (`permanent`, 50 calls, 7 days, `shell syntax`, stdin `utf8-text`) may need to unselect by default.
4. May the manifest carry lifetimes beyond today's caller ask (`permanent`, 365 days)? And is a manifest hint of `permanent` pre-selected or only offered, since the tool is the author (decision 96 pre-fills it)?
5. Persistence of a pending set across a restart (this spec: yes, a file) versus in memory like holds. A file survives a hostile restart loop with attacker-chosen ttl; memory loses the owner's pending work on an update.
6. Notice content: summary only (this spec) versus the entries in the notice. Summary means the card needs the passphrase-less list to be complete only after an admin-signed read; entries in the notice would need a new frame size and show unverified text on an unauthenticated read.
7. Per-set cap of 50 entries and text of 512 characters: confirm the numbers (hard to raise later without reading old frames; `sealed` size is the real cap).
8. Does an exact entry in a manifest that the grammar accepts with shell syntax (`2>&1`, `|`) stay allowed (decision 121 today), or must a manifest refuse it and require a typed text? A manifest is machine-written and can be large, so a human may not read every line.
9. Whether `machine admin allow-set --all` (no per-entry review on the CLI) exists at all. Convenience for a trusted tool versus the P-5 intent that the human reads what is signed.
10. A set granted once and never reviewed again: should the Allowed page show "from set <name> <digest>" (needs a field in the signed policy body, thus a body version bump, irreversible) or stay without provenance (this spec)?
11. Owner of the manifest contract in task, queue, flow: the three tools need the same `remote manifest` output; who versions it, given that `machine` must not execute them.

## Caller-proposed pattern (decisions 164 to 169)

**Status:** v0.2, 2026-12-06. P1 PARTLY BUILT (discovery, no wire): `suggestPattern` (machine-core, tests T in `suggestPattern.test.ts`), `machine run --explain-pattern`, the stderr hint, help text, README snippet (`runPattern.ts`, `runPattern.test.ts`). NOT built: `checkCallerPattern` (needed by `--pattern`, P2), the webcrypto copy of `suggestPattern` (P3), `batch-allow --check` hint, `--pattern`, `ask.pattern`, card rows. Deviations from the text below, forced by P1 having no `--pattern`: the hint and `--explain-pattern` print the Allow the owner signs (`machine admin allow <m> --shell <s> -- "<template>"`) instead of a `machine run --pattern` line; the JSON v1 has no `runArgs` yet (added with `--pattern`); the hint is also suppressed on stderr with `--json`. Picked here (spec left open): exit code 1 when nothing varies (2 usage, 3 unknown machine); `duration(1,max)` max = (10^digits - 1) of the sample unit, capped at 365d; `int(0,10^digits - 1)` capped at 2147483647; label = the flag name, else `id`/`n`/`d`; the hint appears at the 2 s notice, else in the refusal text for `not-listed`, `denied`, `no-policy`. User question 2026-12-06 (screenshot: a held `task list -p ab6b11a2` with the caller's reason): agents ask for commands that carry a changing value (hex id, uuid, number, duration), so every call is a new held request and a new allow. Goal: the CALLER proposes a typed template with the exact command as sample, and learns that it can.
**Not a new right:** the pattern is display data that pre-fills the Allow, like the ask (decision 96, T-66). The request stays held until an admin-signed entry matches (hard rules 3 and 4); `authorize` is untouched.
**Partial by phasing (read first):** phase P1 (discovery, offline, no wire) tells agents what to ask but changes nothing on the target; the allow count only drops once P2 (wire) and P3 (card) ship and the owner picks `Any`. See "Phasing of the pattern".

### Facts checked in code (2026-12-06)

| Fact | Where |
|---|---|
| `task` is not in the read-only table, so `proposeGenericEntry` returns nothing for the screenshot's command: a second heuristic is needed | `hold-for-approval.md` "Read-only requests", `genericReadOnly.ts:135` |
| `hexid` needs its length: `<p:hexid(8)>`; the bare `<p:hexid>` is refused (`hexid needs its length`) | `typedParams.ts:135` |
| A placeholder never stands for the first token or a flag; fixed words charset `[A-Za-z0-9._/:@+-]`; at most 8 placeholders, 2048 characters | `typed-parameters.md` "Entry grammar" |
| The counter of a limited entry is per entry, not per value: `--times 1` on a pattern is ONE call for all values | `cliHelp.ts:95` |
| `ask` is a key of the SIGNED request body; the shape is checked before the signature (any object), the content after it; an unknown key is `bad-ask` worded `the caller runs another version of machine` | `request.ts:105-110,138`, `callerAsk.ts:53` |
| The caller maps only `malformed` to `<m> may be too old to read what you ask`; a `bad-ask` is printed as is | `cliNetwork.ts:837` |
| There is no "held" frame: the caller learns it only from the 2 s wait notice or the final answer | `hold-for-approval.md` "Default and setting" |
| A strict parse failure of the `ask` of ONE waiting row fails the WHOLE `requests-list` answer (`malformed requests list ... incompatible version`); a notice with an unknown `ask` is refused as a whole | `requestsList.ts:163,194-196`, `requestNotice.ts:169-172` |
| `request-notice` frame is 4 KiB, command up to 2048 | `requestNotice.ts:11-12` |
| `unallowableCommand(shell, text)` already checks a typed text without any key | `policyEdit.ts:122-140` |

### Caller side

```
machine run <m> [--shell <s>] --pattern "<typed entry>" [--times <n> | --for <d>] [--why <text>] -- "<exact command>"
machine run [<m>] [--shell <s>] --explain-pattern "<command>" [--json]         # offline, no connection, no key
```

`--pattern` is checked by ONE pure function `checkCallerPattern(shell, command, pattern)` (machine-core, copied into machine-webcrypto, equality test) before any connection, again by the target and again by the admin machine. Every refusal names the cause and the fix:

| Check | Refusal fix |
|---|---|
| at most 512 characters, printable ASCII | allow the exact command instead |
| `unallowableCommand(shell, pattern)` | the same words as an Allow |
| `parseTemplate`: grammar, existing types only (`enum int duration name port hexid uuid`; phase 2 types only once shipped) | names the token and the type list |
| at least one placeholder | `no placeholder: this is the exact command, remove --pattern` |
| `matchTemplate(pattern, command)` | names the first token that differs and the reason of the type |
| the run waits (as for `--times`: `--no-wait` with a pattern is refused, nobody would read it) | same message as the ask |

- `--pattern` with `--times n` is allowed; the card and `--help` say `calls are counted for the whole pattern` (open question 7).
- A command that is already allowed runs and the pattern is ignored (it must still be valid), as for the ask.

### Verification and wire

- Working choice: a fourth key `pattern` of the `ask` object (signed with the request, not editable in transit). It reuses every carrier of the ask: `Hold.ask`, audit line `held`, `request-notice`, `requests-list` rows, `machine requests`, the card.
- The target runs `checkCallerPattern` after the signature and the ask checks; a failure answers `refused: bad-pattern` AT ONCE (nothing held, never clamped), with the fix.
- Older target: with the ask but without the pattern it answers `bad-ask` (`unknown key "pattern": the caller runs another version`); before the ask, `malformed`. Both are loud and run nothing. New caller mapping: a `bad-ask` naming `pattern`, or a `malformed` on a request with a pattern, prints `<m> may be too old for --pattern: run machine cli update ON <m>, or run without it`. No fallback to the exact command.
- Older RECIPIENT or ADMIN machine: a notice refuses the unknown field (as for the ask); a `requests-list` answer that holds one such row fails whole for an older admin machine. Loud, but it hides every waiting request of that target from that machine until it is updated: pin by a failing test; the refusal text must say `update <admin machine>` (open question 1).
- Caps: pattern 512 characters, 8 placeholders, one per request; command plus pattern plus fixed fields must fit the 4 KiB notice (test the worst case); no new rate limit (the 60 `run` frames per minute and the hold limits apply); matching cost is bounded by the caps.

### The held card and `machine requests`

```
( ) Any:  task list -p <p:hexid(8)>      proposed by the caller   [inside what the app would guess]
( ) Only: task list -p ab6b11a2
    accepts: task list -p 00000000, ...   refuses: task list -p ABC, ...
```

- The ADMIN machine recomputes everything from the two texts (`checkCallerPattern`, `templateExamples`, `canonicalEntry`) and signs what it parsed, never a field the target computed (rule of "Authorization"). A pattern invalid on the admin machine shows `the caller's pattern is not valid here: <reason>; exact command only`, never silently hidden.
- Pre-selection (envelope): `Any` is pre-selected only when every placeholder stands for a token that `suggestPattern` classes as volatile AND its type is the one the app would infer or narrower, or the pattern equals the read-only generic proposal. Otherwise `Only: exact` is pre-selected and `Any` carries the flag `wider than the app would guess: <p> stands for the word "list"`. Reason: the app, not the caller, decides how wide a default is; `task <c:name> -p <p:hexid(8)>` would allow `task delete`.
- The two possible `Any` rows (caller, read-only generic) are deduplicated by template text; the read-only generic keeps the selection (app-derived, whitelist-checked), the caller's stays as an alternative.
- Lifetime pre-fill unchanged (caller ask, renewal, read-only, last choice, Once); the summary adds `calls are counted for the whole pattern` when a count is chosen.
- `machine requests`: two lines, `exact:` and `pattern (proposed by the caller):`, each a full `machine admin allow <m> --shell <s> -- "..."`; the CLI never pre-selects.
- After an Allow of the template, the policy holds the text as the admin machine parsed it (`canonicalEntry`); the caller's bytes are not stored.

### How agents discover it

| Channel | Content |
|---|---|
| `machine run --help` and `machine --help` | one paragraph: values that change (hex id, uuid, number, duration) travel as a pattern; `--pattern`, `--explain-pattern`, the types, the counter per entry |
| Hint on stderr | ONCE per run, only without `--pattern` and when `suggestPattern` finds something: at the 2 s wait notice and in the final refusal text (`not-listed`, denied, deadline). Computed locally from the caller's own command: nothing travels. It serves the NEXT call: the request in flight is signed and stays exact. Never in `--json`, never on stdout |
| `--explain-pattern` | offline, no key, no connection; exit 0 with a suggestion, a distinct non-zero code (from the `EXIT` table, to pick) when nothing varies, so `&&` chains fail loudly |
| Agent snippet | below; copied into `getting-started.md` when built |

Hint (ASCII, one line):

```
Fix: on the admin machine run: machine admin allow thinkcentre --shell sh -- "task list -p <p:hexid(8)>"
```

Since B2 (2026-12-22) the pattern is the `Fix:` line of a `not-listed` refusal (the exact command only is logged), not a separate `[hint]` line, and nothing is printed while the request is held.

`--explain-pattern` text (the shell is never guessed silently: `shell: sh (assumed: default of this machine; --shell or a machine name overrides)`):

```
command:  task list -p ab6b11a2
template: task list -p <p:hexid(8)>
  p = hexid(8)  "ab6b11a2"  exactly 8 characters of 0-9 a-f
unmatched: none
run: machine run <machine> --shell sh --pattern "task list -p <p:hexid(8)>" -- "task list -p ab6b11a2"
```

`--json`: `{"v":1,"ok":true,"shell","shellSource":"flag|peer-default|assumed","command","source":"volatile|read-only","template","params":[{"label","type","sample","accepts"}],"unmatched":[{"token","why"}],"accepts":[...],"refuses":[...],"runArgs":["--pattern","<template>"]}`; nothing found: `{"v":1,"ok":false,"reason":"no-variable-token","message":"..."}`. `runArgs` spares the agent the shell quoting.

Snippet for the CLAUDE.md or skill of any tool that calls `machine run`:

```
Remote commands go through `machine run <m> -- "<cmd>"`; the owner allows one command SHAPE at a time.
A changing value (hex id, uuid, number, duration) in the command makes a new request per value: run `machine run --explain-pattern "<cmd>"` first (offline).
If it prints a template, call `machine run <m> --pattern "<template>" -- "<cmd>"` and reuse the SAME template on every call; never write a wider type than it printed.
Never add `--times 1` to a pattern (the counter is per entry, not per value); give a reason with `--why`.
A held call waits for the owner: do not retry it with another spelling of the same command.
```

### One heuristic, reused

`suggestPattern(shell, command)` (machine-core `suggestPattern.ts`, copied into machine-webcrypto, equality test as for `genericReadOnly.ts`) is the single entry point:

1. `proposeGenericEntry` first, unchanged (`source: read-only`).
2. Else the volatile scan (`source: volatile`): every token after the first that is not a flag, or the value after `--opt=`. Canonical uuid gives `uuid`; `[0-9a-f]{6,64}` with at least one digit and one letter gives `hexid(len)`; `0` or `[1-9][0-9]{0,9}` gives `int(0,10^d-1)` for d digits (precedent: `int(0,99999)` in `genericReadOnly.ts`); `[1-9][0-9]{0,9}[smhd]` gives `duration(1,<bound derived from the sample>)`. Never `name`, `enum` or `port` (too wide or ambiguous). A value with no type (date, e-mail, path) stays fixed and is listed in `unmatched` with the reason.
3. Same safety order as `genericReadOnly.ts`: the text must parse, match its command, hold at most 8 placeholders and pass `unallowableCommand`; otherwise no suggestion.

Consumers: `--explain-pattern`, the hint, the envelope check of the card, `batch-allow --check`. The page does not call it for a request without a caller pattern (open question 8).

### Interplay with the set request

- Same validator and caps as a manifest `text` (512 characters, typed grammar): a tool author writes the manifest entry from `--explain-pattern`; `batch-allow --check` prints the same one-line hint for an EXACT entry that carries a volatile token and never rewrites it.
- A held `run --pattern` and a pending set entry with the same `(shell, text)` are one entry: one Allow serves both (idempotence above); the card link `also in set <name>` is phase 4.
- Phase 2 types (`path host ref`) may appear in a caller pattern once shipped but are never produced by `suggestPattern` and never pre-selected (they need an owner-chosen root or list).

### Threat rows and decisions

Reserved, not yet appended to `threat-model.md` and `_index.md` (both carry uncommitted edits): next free are T-105 (T-93 to T-98 stay reserved by `typed-params-phase2.md`, T-99 to T-104 are used above) and decision 164 (153 to 156 reserved, 157 to 163 used).

| ID | STRIDE | Threat | Mitigation | Status | Decision |
|---|---|---|---|---|---|
| T-105 | E | A caller-chosen pattern is wider than needed and signed by habit (`task <c:name> ...` generalises a command word) | Never pre-selected outside the envelope; the card says why; accepts and refuses samples computed on the admin machine; grammar whitelist; no new type; `Only: exact` is one click; hard rule 4. Residual: an owner who always picks `Any` | Planned (spec) | 164, 166 |
| T-106 | T, I | The shown pattern differs from what is signed, or a pattern that does not match its command is shown (display injection, T-42) | Target and admin machine both run `checkCallerPattern`; the admin signs `canonicalEntry` of what it parsed; printable ASCII, text nodes only; a mismatch is `bad-pattern` at once | Planned (spec) | 165 |
| T-107 | D, I | One held request with `ask.pattern` makes an older admin machine or recipient unable to read the whole `requests-list` or the notice | Strict refusal names `update <machine>` (loud, never partial); `machine admin allow` and the CLI on the target keep working; the older-admin read is pinned by a failing test; caps keep the notice under 4 KiB | Planned (spec) | 164 |
| T-108 | I | A lifetime read per value: an owner or an agent believes `--times 1` on a pattern is one call per id | The card, the summary and `--help` say `counted for the whole pattern`; the snippet forbids `--times 1` on a pattern | Planned (spec) | 164, 168 |

| # | Decision | Reverse by |
|---|---|---|
| 164 | The caller's template is the wish `ask.pattern` (working choice, open question 1); display data only | stop sending it; targets keep refusing unknown keys; audit lines already written keep the field |
| 165 | One function `checkCallerPattern`, three verifications: caller CLI, target (`bad-pattern` at once), admin machine (re-parse, signs what it parsed) | restricting only: dropping the target check leaves the card check |
| 166 | Pre-selection only inside the envelope of `suggestPattern`; else exact | one rule in the card; UI only |
| 167 | One heuristic `suggestPattern` wrapping `proposeGenericEntry` plus the volatile scan (`uuid hexid int duration`) | remove the volatile scan; the read-only path stays |
| 168 | Discovery by help text, one stderr hint (no wire), offline `--explain-pattern`, documented snippet | text only; the hint wording is NOT a contract, `--explain-pattern --json` v1 is |
| 169 | Phasing P1 to P3 below | each phase ships alone |

### Phasing of the pattern

| Phase | Content | Effect |
|---|---|---|
| P1 (built except `checkCallerPattern`, see Status) | `suggestPattern`, `checkCallerPattern`, `--explain-pattern`, the stderr hint, help text, snippet | no wire or target change; agents and owners learn the shape, the owner can already sign it with `machine admin allow -- "<template>"`; does not reduce holds by itself |
| P2 | `ask.pattern` on the wire, `--pattern`, `bad-pattern`, carriers (hold, audit, notice, list), two lines in `machine requests`, caller mapping of old targets | the hold carries the proposal |
| P3 | Card rows, envelope pre-selection, webcrypto copies, scenario, `npm run check:layout` | one click `Any` |

### TDD plan (pattern)

1. `suggestPattern.test.ts`: the screenshot command gives `task list -p <p:hexid(8)>`; table of tokens (uuid, hex, `deadbeef` stays fixed, digits, durations, a date left in `unmatched`); read-only precedence; every suggestion parses, matches and passes `unallowableCommand`; property test: never a placeholder on the first token or a flag; copies identical.
2. `checkCallerPattern.test.ts`: each refusal row with its exact fix text; envelope true and false cases (`task <c:name> -p <p:hexid(8)>` is outside).
3. `verifyRequest`: valid pattern, non-matching, no placeholder, 513 characters, unknown type, replay and key order as for the ask; `bad-pattern` before any hold exists.
4. Old builds: `bad-ask` and `malformed` mapped to the update hint; an older admin machine reading a `requests-list` row with a pattern (loud, names the machine); an older recipient and a notice.
5. CLI: `--pattern` with `--no-wait` refused; `--explain-pattern` opens no socket (asserted), stable JSON, exit codes; the hint is printed once, never on stdout or in `--json`, absent with `--pattern`.
6. No new right: a held request with a pattern stays `not-listed` until an entry is signed; the policy body after Allow holds the admin's canonical text.
7. Page: jsdom card, `check:layout` on the real dev server, the signed bytes of the browser equal the core's.

### Open questions (irreversible or needing the owner: NOT decided)

1. Wire location: `ask.pattern` (working choice), a separate body key (older targets then answer `malformed`, already mapped; 11 to 13 keys), or a new frame. Once shipped, old and new builds are carried for good; the `ask` choice makes an older admin machine lose the whole `requests-list` of a target that holds one pattern (T-107). Also the refusal reason name `bad-pattern`.
2. Signed text: exactly as the caller typed it, or only the canonical form of `canonicalEntry` (the target would refuse another spelling). It becomes the wire contract.
3. Caps and the type list a caller may name: 512 characters and all seven types (this section), or only `hexid uuid int duration`. Widening later is cheap; narrowing breaks callers already deployed.
4. Audit: does the `held` line carry `ask.pattern` in full (append-only chain, archives never deleted, `audit verify` readers) or only a flag and a hash?
5. Contracts that agents will copy into other repos: the flag names `--pattern` and `--explain-pattern`, the `--json` schema v1, the exit codes; the snippet lands in the CLAUDE.md of tools outside this repo and cannot be fixed in step.
6. Hint channel: stderr only (this section), or also a key in the `--json` refusal document; a script that parses it creates a second contract.
7. Owner posture, not a wire matter: the envelope pre-selection (this section) versus the literal request "template always pre-selected" versus never pre-selected; and whether `--times n` with `--pattern` should be refused by the CLI instead of explained.
8. Whether the app itself offers an `Any` row for a NON read-only command when the caller sent no pattern (today only a read-only command gets an app-made template): a posture change that moves the default width from the owner's habit to the app's heuristic.

## Sleeping target: what the page shows (MACH-250)

A set lives on the target; the page reads it with a live session, so a sleeping target used to hide it.

- Built: this machine keeps what it sent (`sent-sets.json`, written before the target is reached: pending delivery, then delivered) and the last good read per peer (`remote-requests-cache.json`). When the live read fails with `unreachable`/`no-answer`, the page lists both, labelled "Not delivered yet" / "As of <time>", approvable through the normal signed policy.
- Not listed from a copy: held requests (live connections). Refusals (`not-a-recipient`, too old, bad signature) are never replaced by a copy.
- `asleep` is told only when a Wake click got no answer (the cause says a wake was tried); a failed connection alone stays `unreachable`. Wake is a click only, never from the page or daemon on their own.
- Limit: a request created ELSEWHERE while the target sleeps is invisible to this machine until the target answers. That is MACH-171 protocol work: "messages for other machines are stored in an inbox on each machine" (see distributed-mode.md).
