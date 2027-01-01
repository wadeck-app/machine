# Input channel for `machine run` (decision 114, ACCEPTED, first slice built)

Status: accepted by the owner 2026-11-28. Built: core, executor, daemon, CLI (`--stdin` on `run`, `--stdin/--stdin-max/--stdin-chars` on `admin allow` and `policy allow`), `run --json` outcome documents. NOT built (out of scope of the first release): the caller declaration in the page data of the Requests page (the page shows no input at all), the Allow dialog, the badges of the Permissions page, the `machine-webcrypto` policy builders (the browser copy only READS version 3 bodies), xml, a per-entry output cap. Requested by task-owner. Points marked "decided 2026-11-28" were ambiguous in the proposal and chosen by the simplest consistent reading.

Amended 2026-11-29 (D-stdin-caller-declared, user via task-owner): the held request and the suggested allow line come from a rule the CALLER declares, never from the payload. See "Caller declaration".

## Need

A command that reads a JSON request on stdin. Before: a command is one printable-ASCII string of at most 2048 characters and runs with stdin closed (`machine-exec/src/run.ts`, T-19).

## Rules

| # | Rule |
|---|---|
| R1 | Data is never command: the payload never reaches the command line, the environment, the shell or a log. It is written to the stdin pipe of the spawned process and nothing else. |
| R2 | The allow entry DECLARES the input. No declaration = no input accepted. |
| R3 | The signed request carries the size and the SHA-256 of the payload; the target refuses a payload whose size or hash differs. |
| R4 | The audit log keeps size and hash, never content. |
| R5 | The command line stays ASCII. The payload is UTF-8. |

## Declaration

Entry field `input: { format: 'text' | 'json', maxBytes, chars }`, in a new body version (decided 2026-11-28: **version 3**; the detached-job `detach` of `detached-jobs.md` also named version 3: that feature is cancelled, no conflict). An older reader refuses version 3 by name (`unsupported version 3 ... machine cli update`); a version 1 or 2 body holding `input` is refused too. `machine admin allow` and `machine policy allow` build version 3 only when an entry declares an input, and the version goes back down when the last such entry is removed.

- Admin side: `machine admin allow <machine> --stdin json --stdin-max 64k --stdin-chars letters+digits+space -- "task remote-call"`. `--stdin` takes `text` or `json`; `--stdin-max` takes `<n>k` (KiB) or bytes, default 64k, at most 512k; `--stdin-chars` is mandatory (no implicit set).
- Caller side: `machine run <machine> --stdin <file|-> [--stdin-format text|json --stdin-chars <families> [--stdin-max <n>k]] -- <command>` (`-` reads the local stdin; a terminal is refused with the fix). The three declaration flags are "Caller declaration" below. Works with `--json --no-wait --no-wake --shell`. Listed in the `run <machine>` entry of `machine --help` (feature detection reads it).
- Allowing the same command again with another declaration REPLACES the entry (the declaration is what it authorizes; shown as `limits updated`), the same declaration is "already allowed".
- Shown wherever an entry is shown (`machine allowed`, `--list`, the signing summary of `sign-policy`): `[stdin: json, letters+digits+space+json, up to 64 KiB]`. Before the passphrase `admin allow` prints what the payload may be and the warnings below.

## Caller declaration (D-stdin-caller-declared)

| Case | Behaviour |
|---|---|
| (a) command already allowed, entry covers the payload | works with no declaration flag |
| (b) command not allowed yet | the caller passes `--stdin-format text\|json`, `--stdin-chars <families>`, optional `--stdin-max <n>k` (default 64k, at most 512k); same parser, names and rules as `admin allow` (`parseInputDeclaration`) |
| (c) not allowed, payload, no declaration | refused `input-declaration-missing` (`refused:input-declaration-missing`, exit 255 as every machine refusal), never held; the text names `--stdin-format <text\|json> --stdin-chars <families> [--stdin-max <n>k]` and `machine admin allow --help`, never payload content. Applies to `not-listed`, `no-policy`, `expired`, `exhausted`, with or without a wait |
| (d) declaration on an allowed command | accepted; the payload must satisfy it; the entry still decides; a declaration the entry does not cover (other format, larger maximum, a family the entry lacks; `utf8-text` of the entry covers all) is `input-not-allowed` naming the mismatch (families and sizes only) |
| (e) older target | the declaration is a key of the signed body (`inputDecl`, with `input`; up to 12 keys): an older target reads it as `malformed`, the caller says `target-too-old` as for any input. No silent fallback |

- Carried in the signed body (not the frame), so it is authenticated like the request. Untrusted: the target validates it with the admin entry rules (exact keys, canonical order, `json` family iff format json, `utf8-text` alone or with `json`; invalid: `bad-input-declaration`, `refused:other`) and checks the payload against it BEFORE the policy (`input-chars`, `input-format`, `input-too-large`), so a payload that breaks its own rule is never held.
- Stored in the hold (`Hold.inputDecl`), written in the audit line `held` (`inputDecl`: the caller's rule, not payload data), listed by `machine requests` (text and `--json`: `inputDecl`). The allow line is `declarationFlags(inputDecl)` verbatim (`--stdin <fmt> [--stdin-max <n>k] --stdin-chars <families>`); `suggestInput` (payload-derived) is removed. A held row without a declaration (older log line) suggests nothing.
- An Allow whose entry does not cover the declaration refuses the held request (`input-not-allowed`) as for any mismatch: an owner who narrows the entry (for example a smaller maximum) must expect the caller's declared maximum to be refused.

## Characters: a whitelist union

Families, canonical order (a signed declaration must list them in this order): `letters` (Unicode letters and combining marks), `digits` (0-9), `space` (space and line feed), `punct` (`. , : ! ? - _ ( )`), the explicit characters `slash backslash dquote squote backquote semicolon ampersand pipe dollar lt gt at hash percent star plus equal tilde caret brace-open brace-close bracket-open bracket-close`, `json` (`{ } [ ] " : , \ /`), `utf8-text`.

- `utf8-text` (decided 2026-11-28; `text` was not used because `--stdin text` is a format): every character except the always-refused ones, i.e. accents, punctuation, spaces and line feeds in strings. It stands alone, or with `json` (a union that reads narrower than it is, such as `utf8-text+digits`, is refused). It is named in `machine admin allow --help` and in the refusal of a character. `admin allow` warns that it is safe only because the payload goes to stdin and nowhere else.
- `json` belongs to `--stdin json`: it is added when not typed (said with an `[info]`, the signed entry always lists it) and `--stdin text` with `json` is refused (decided 2026-11-28).
- Always refused whatever the union: NUL and every other control character except the line feed (**tab and carriage return are refused too**: pretty-printed JSON must use spaces and LF), bidirectional controls, bytes that are not UTF-8 (unpaired surrogates included). A BOM is a character like another.
- `xml` is not built; `--stdin-chars xml` says so.

## Validation by format

- `text`: UTF-8 and the union.
- `json` (decided 2026-11-28: well-formed only, no business validation): strict `JSON.parse` of the UTF-8 text, passed on byte for byte, nesting at most 32, a duplicate key refused, and a key `__proto__`, `constructor` or `prototype` at any depth refused, escapes included (D7/D8). Depth, duplicates and keys are found by a scan that never builds the value, before `JSON.parse`.


- Raw bytes only (decided 2026-11-28, security review of b4061db): the daemon judges well-formedness and character classes on the RAW bytes. JSON escapes inside strings (a backslash-u sequence for NUL or a bidi control) are NOT interpreted, so the receiving command decodes them and must validate its fields; zero-width and private-use characters are not refused by `utf8-text`. Said to the owner in `machine admin allow --help` and in the summary printed before the passphrase.
- Refusal texts are fixed (R4): an invalid JSON names the offset only (`not valid JSON (position N)`, a number from the parser, never its excerpt), a duplicate key names its depth (`a key appears twice in one object at depth D`), never the key. Tested with a secret in the payload on every refusal path (`stdinInput.test.ts`, `peerServiceInput.test.ts`): it is in neither the answer nor the audit lines.
## Target checks, in this order

1. The signed body and the frame agree: a signed input needs a payload and the reverse, the payload is canonical base64, its size and SHA-256 equal the signed ones (otherwise `input-format`: swapped or altered). Done before the policy, so a held payload is the signed one.
2. The command matches an entry (as before; otherwise `not-listed`, held when the caller waits). If that entry declares no input: `input-not-allowed`.
3. Size at most the entry's `maxBytes` (`input-too-large`, the message names the maximum), UTF-8, the union (`input-chars`: code point and position, never the character), then the format (`input-format`).
4. Audit `accepted` with `input: {bytes, sha256}`, then spawn with a stdin pipe only when the entry declares an input; write the payload and end the stream. A command that does not read is not an error (EPIPE, and EOF on Windows, are ignored). A request with no payload on an entry that declares an input runs with an empty stdin. A refusal does not count a call.

## Wire

Decided 2026-11-28: the payload travels in the SAME `run` frame as a base64 string (`input`), not in a following `run-input` frame (no target state between two frames, nothing to chunk). The signed body gets `input: {bytes, sha256}`. Checked, not assumed: 512 KiB is 683 KiB in base64 and crosses the real mutual TLS channel in one frame under the 1 MiB cap (`inputFrame.test.ts`), so the ceiling stays 512 KiB. A target without the feature refuses the 10 or 11 keys body as `malformed` (fail closed): the caller says `target-too-old`. Ambiguous by design (decided 2026-11-28): a current target also answers `malformed` for a damaged request and the protocol carries no version, so the text says "malformed: the target is older than this feature or the request is damaged" and gives both fixes.

## Held requests (D1, D2)

A held request keeps the payload in the memory of the daemon only (the hold table, gone with the hold, with a Deny, at the deadline and at a restart). The audit line `held` carries size and hash. `machine requests` on the machine that holds it asks the daemon for the payload and shows it escaped (control characters and bidi marks as `\uXXXX`, first 4 KiB, then a cut marker), with size, first 16 hex of the hash, and the rule the caller declared as flags to add to the allow command (`--stdin json --stdin-chars letters+digits+space+json`: a proposal, the owner edits and signs; never derived from the payload). Without the daemon the row says the payload is kept in the daemon memory. The Allow of the Requests page writes the caller's declaration into the entry (2026-12-05, queue-owner report: it used to sign an entry that declared no input, so the held run ended `input-not-allowed`): the row carries `inputDecl` from the live list (`requests-list` answer, parsed strictly: an invalid declaration is refused loudly), from the daemon list and from the held notice (`request-notice` optional key `inputDecl`; an older recipient refuses the frame), and the dialog says before the passphrase that the entry accepts stdin. A refusal after the wait reaches the page with its reason and message (`request-notice-end` optional `reason` and `message`, both or neither). The Permissions badges (D2, `parsed` / `pattern`) are the deferred browser part. An Allow that lists the command without a declaration refuses the held payload (`input-not-allowed`) and drops it. The `--stdin-max` of the proposal is the declared one (the payload satisfied it, so the Allow it suggests accepts the payload). `heldInputs` is a daemon command for the terminal of the owner: no route of the browser module calls it (`heldInputsNotReachable.test.ts` of app-module-machine), and it returns the 4 KiB preview, never the full payload.

## Refused requests (MACH-146, 2026-12-22)

A request refused and never held (no `--wait`, or a refusal after the hold) carries the caller's declaration like a held one; before, its Allow signed an entry with no input and the next run ended `input-not-allowed`. Declaration only, never payload data, size or hash.

| Where | Field |
|---|---|
| audit line `refused` | `inputDecl` next to `input` (only when the request had a payload) |
| `request-notice` state `refused` | optional `inputDecl`, same rule as `held` |
| `requests-list` `pending[]` group | optional `inputDecl` (latest refusal of the group decides); an invalid one is refused loudly (`the stdin declaration of a refused request`) |
| page `PendingRow`, `machine requests` allow line | `inputDecl`, `declarationFlags` in the allow line, `Accepts stdin` badge |

Compatibility: no frame version, optional keys. An older admin machine ignores the group key (signs no declaration, as before); an older notice recipient refuses the frame (unknown field), as for a held notice. 
Groups are made by `not-listed`, `no-policy`, and `input-not-allowed` refusals that carry `inputDecl` (command listed, entry without the declaration or narrower):

- The row stays until the matching entry covers the declaration. Its Allow is the usual admin-signed one: it replaces the entry, declaration and lifetime included.
- No row without a declaration (the caller passed no `--stdin-format` / `--stdin-chars`): nothing to sign, and the rule is never derived from the payload.
- No row when a typed entry matches: it shadows the exact entry an Allow would add. The owner edits the typed entry.
- No request notice is sent for it (`NOTIFIED_REASONS` unchanged): the admin sees the row when it reads the machine.

## `machine run --json`: one document for every outcome (D5)

Exit codes are unchanged (the remote code, 255 for a failure of machine, 2 for a command line that does not parse). Every outcome prints exactly one JSON document on stdout, the human text stays on stderr. Full table and pinned shape: `run-log.md`, "`machine run --json` shape". Codes, stable and never renamed: `ok`, `refused:not-allowed`, `refused:input-not-allowed`, `refused:input-too-large`, `refused:input-chars`, `refused:input-format`, `refused:other`, `unreachable`, `timeout`, `denied`, `target-too-old`, `unknown-machine`, `usage`, `failed`, `refused:input-declaration-missing` (added 2026-11-29, appended). `refused:other` and `failed` were added (decided 2026-11-28) so that no outcome is left without a code.

## Unchanged

Output cap 1 MiB and 60 s per command (D4). Revocation catch-up limit 30 per minute. Frame limits.

## Not verified

On a real network and on real targets other than the test host: PowerShell and macOS targets, a command that reads a large stdin slowly, the machine-webcrypto reading of version 3 in a real browser. The 512 KiB frame was crossed on loopback only.

## Test plan (done, in this order)

Caller declaration (`inputCallerDeclared.test.ts` of machine-core, `peerServiceInput.test.ts`, `runStdinCli.test.ts`, `holdInputE2e.test.ts`, `stdinHelp.test.ts`); entry parse and sign with and without `input` (`policyInput.test.ts`); declaration and payload matrix (`inputDeclaration.test.ts`, `stdinInput.test.ts`); executor stdin, byte-exact, never reads (`runStdin.test.ts` of machine-exec); target checks, audit without content, hash swap, held payload (`peerServiceInput.test.ts`, `holdInput.test.ts`, `holdInputE2e.test.ts`); old target (`target-too-old`, `runOutcome.test.ts`); frame cap (`inputFrame.test.ts`); `run --json` full shape and every code (`runStdinCli.test.ts`, `runJsonShape.test.ts`).

## Visible before the click (2026-12-06, user feedback)

The caller's declaration is part of what an Allow signs, so the owner sees it before clicking: badge `Accepts stdin: json, up to 64 KiB` (danger and `(broad)` for `utf8-text`, `punct` or a maximum above 16 KiB) on the held card, the Allow dialog, the pending table and the batch bar (per distinct declaration), and `[warn] ... the Allow accepts stdin, asked by the caller, not decided by you` in `machine requests`. Details and checks: `admin-ui.md`, "Stdin is visible before the Allow". The `NOT built` list above still holds for the Permissions badges.

## Field lists on screen (MACH-333)

A declaration with `fields` (`allow-set-request.md`, "Manifest format"). `machine run` has no flag for a list, so on a held or refused request it comes only from a caller that signs it itself; in practice lists arrive with sets.

| Surface | Shown |
|---|---|
| Requests table, column "Allowed fields" (present when a shown row has a list) | monospace, 4 fields then `+N more fields`, in a window under 1180 px each on one line cut at 128 px (tooltip, full list in the open row), and with the Actor column the age is under State instead of an Asked column; a row without a list: `Any JSON (broad)` or `Any text (broad)` |
| Set row with several stdin commands | a count (`1 of 2 commands with stdin have a field list`), never mixed fields |
| Open row, open set entry | table of every field and its rule; fields of a list as `key[].sub` |
| `machine requests` (held, refused, notices) | one line per field, 4 then `+N more fields (--full)` |
