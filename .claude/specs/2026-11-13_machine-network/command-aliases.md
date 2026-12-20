# Command aliases `<@name>`

**Status:** v0.2 PHASE 1 BUILT, 2026-12-20, todo #352 (decision 183, accepted on the owner's go). Phases 2 and 3 (section 10) are not built; see section 12. Syntax chosen by the owner. Extends `typed-parameters.md` (grammar, matching, V1-V5) and `typed-params-phase2.md` section 3 (compound tokens, path-token refusal of decision 180).
**Evidence:** code read in `policy.ts`, `template.ts`, `policyEdit.ts`, `peerService.ts` (1309-1446), `launch.ts`, `allowSafety.ts`, `adminAllow.ts`, `aliases.ts`, `cliHelp.ts` (cited as file:line or function). Nothing was run; behaviour of shells is general knowledge.

## 1. Goal, constraints

Goal: the admin signs `<@flow> show <id:name>` instead of `/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow show <id:name>`; `flow` and `sbx` are defined once per target machine.

Owner constraints: machine only validates and passes commands (no folders, no PATH, no program table); generic text substitution, not path-specific.

Non-goals: parameters (`<@name:...>` is reserved, section 3), nested aliases, shell-aware parsing, resolving a program.

## 2. Data model

- New field `aliases` of the policy body: `[{ name, text }]`, sorted by `name`, omitted when empty (same pattern as `deny`, `policy.ts:125`). Per TARGET machine, shared by every peer list and by the deny list.
- Signed and applied with the policy: same domain (`machine/policy/v1`, or `policy-local/v1` in mode `local`), compare-and-set, `rollback` guard, `notBefore/notAfter`. No new document, no new wire frame, no new store. The expansion text never comes from the caller: a request can only SELECT a name (section 4).
- Body version 5 whenever `aliases` is present (`policyBodyVersion`, `policy.ts:96`; `POLICY_MAX_VERSION` is 4 today). Required, not optional: a build that reads an entry `<@flow> show x` of a v1-v4 body takes it as an exact entry and could be asked to run that literal text (`sh -c '<@flow> show x'` is a redirection from `@flow` plus a file `show`). A v5 body with `aliases` is refused by a build limited to v4 with `unknown field "aliases"` (the field check runs before the version check, as for `deny`); fail closed either way. The extension and webcrypto signer refuse a body version they cannot summarize with "update the extension".
- Collision: draft decision 156 (`typed-params-phase2.md` section 6) also proposes version 5 for phase-2 types. Whichever ships second takes 6; both are additive.
- Validation (`assertPolicyBody`): every `<@name>` of an allow or deny text resolves to a defined alias; every defined alias is well formed; unknown, duplicate or malformed alias refuses the whole document at signing AND at load (fail closed).
- Body constructors: five sites rebuild a body today (`denyField(` in `policyEdit.ts:312,459,663` and `machine-webcrypto/src/policyEdit.ts:271,418`). Each must carry `aliases` through, as DL-10 requires for `deny`; a constructor that drops them makes every alias entry unresolvable, so the document is refused loudly, never widened.

| Limit | Value |
|---|---|
| aliases per machine | 32 |
| name | `[a-z][a-z0-9_-]{0,31}` |
| text | 1 to 512 characters, printable ASCII 0x21-0x7E and single inner spaces, no leading or trailing space |
| alias uses per entry or request | 8 |
| expanded line | 2048 (`MAX_COMMAND`, `policy.ts:139`), for an entry, a request and a deny entry |
| body | existing 512 KiB and 64 KiB relay-document limits (`typed-parameters.md` Implementation notes) |

Alias text may not contain `<@` (no recursion) or a placeholder shape (`placeholderShape`, `template.ts:94`): an alias is fixed text, never a way to hide a typed parameter.

## 3. Grammar and expansion

One pure function in `machine-core` (`commandAlias.ts`, byte-identical copy in `machine-webcrypto`, `typedCopies.test.ts` extended): `expandAliases(text, table) -> { ok, text, uses } | { ok: false, rule }`. No I/O.

| Rule | Detail |
|---|---|
| unit | the text is split on single spaces, as `matchTemplate` does (`template.ts:312`); a token equal to `<@name>` is replaced by the alias text, every other token is kept byte for byte |
| position | any token, including the program (first word) and a flag position; the whole token only |
| not an alias | `a<@x>`, `--f=<@x>`, `/p/<@x>`, `"<@x>"`: refused (see below); a compound token or flag prefix never carries an alias, so an alias cannot build a path token and cannot bypass decision 180 |
| reserved | a token that starts with `<@` and is not exactly `<@name>` (`<@x:...>`, `<@X>`, `<@>`) is refused: `<@name:...> is reserved for alias parameters (not available in this build)` |
| stray `<@` | any `<@` inside a token that is not a whole alias token is refused in an entry and in a request (no literal `<@`, so a reader can never confuse a redirection with an alias) |
| recursion | none: one pass, the output is never rescanned; an alias text containing `<@` is refused at definition |
| unknown | `<@x>` with no definition: refused (section 4) |
| result | the expanded text is a normal command line: every later step (shape check, `parseEntryText`, `parseTemplate`, `matchTemplate`, `commandTextProblem`) sees ONLY the expanded text, never pieces. A placeholder shape that spans the join of alias text and a neighbour (`<b` + `x:y>`) is therefore caught by `oldShapeIn` (`template.ts:65`) |
| length | expanded line above 2048: refused naming the alias that grew it |

Interaction table:

| Case | Rule |
|---|---|
| exact entry `<@sbx> list` | expanded to `/usr/bin/sbx list`, then an exact entry as today; any printable ASCII, quotes and `;` included, as exact entries allow |
| typed entry `<@flow> show <id:name>` | expanded FIRST, then `parseTemplate` on the result: first word fixed (the alias supplies the program), fixed-word whitelist `[A-Za-z0-9._/:@+-]` (`template.ts:19`), at most 8 placeholders, `finalLength` over the expanded text. An alias text with a quote, `$`, `;`, a space inside quotes, or `@` on a `ps` entry therefore cannot be used in a typed entry: refused at signing naming the token and "comes from <@x>" |
| placeholder next to an alias | independent tokens; token count is the expanded count |
| alias in a typed-value position of a request (`show <@x>`) | the request is expanded like any other, then the VALUE is checked against the type: the alias text is admin-signed and must still satisfy the whitelist. No new right; tested, accepted |
| path-token refusal (decision 180, `pathPrefixRefusal`, `allowSafety.ts:134`) | runs on the expanded text. Aliases cannot produce a path token by themselves (whole token only), but the check MUST NOT see `<@x>` as the program (then `programName` returns `<@x>` and every rule is skipped) |
| warnings (`unsafeTypedWarnings`, `allowSafety.ts:75`) | run on the expanded entry. Existing gap the alias makes common: `programName` keys on the first word (`node`), so `.../node .../flow worker ...` never reaches the `flow worker --command` rule. Fix with the feature: when the program is `node`, `bash`, `sh` and the next non-flag word is a script path, test the rules on the script's basename too |
| byte-for-byte (rule 3) | holds on the expanded string: an exact entry is equal to the expanded request, a typed one matches token by token. Hard rule 3 text is amended: "after expansion of signed aliases" |
| deny list | deny texts are expanded too and matched against the expanded request; both sides expanded means an alias can never be used to slip past a block, whichever form the block or the request uses |

## 4. Where it runs (target, one gate)

1. `peerService` (`:1318`) expands the request ONCE, before `authorize`. Only if the loaded body is version 5 (otherwise no expansion, the text is literal as today).
2. `authorize` takes the expanded request and an expanded view of the entries (expanded text per entry, cached like `templateCache`, `policy.ts:538`). `entryMatches` (`policy.ts:556`) compares expanded against expanded, so a request spelled with `<@flow>` matches an entry spelled out, and the reverse; the executed string is identical in every case.
3. The `Decision` carries the expanded `command`; `runCommand` (`:1420`, currently `body.command`) receives ONLY that string. A test greps that no other path (hold re-check, detached jobs, stdin) hands `body.command` to a launcher.
4. Refusals:
   - unknown or reserved alias: refused at once, NOT held (like decision 123), message `unknown command alias <@flow> on <machine>: the admin defines it with machine admin cmd-alias set ...`. It reveals that a name is undefined (see risk 5).
   - defined alias, no entry: the normal `not-listed` text with the alias form as sent, never the expansion (the caller learns no text it did not write, T-03).
5. `not-listed` detail (`closestDetail`, `policy.ts:581`) is computed on the expanded form, local only.
6. Counter key: `entryKey` (`policy.ts:445`) keeps hashing the text AS SIGNED (alias form). Changing an alias (a node upgrade) must not reset budgets, and a changed alias never increases a budget. Residual: leftover budget follows a retargeted alias (T-142).

## 5. What each party sees

| Surface | Shows |
|---|---|
| Signing summary (CLI, `adminAllow.ts:219`, page) | the entry as written, then `expands to:` the FULL line; for a typed entry the template after expansion and the two accepted and two refused examples of `templateExamples` (computed on the expansion) |
| Alias definition approval | name, old text and new text in full, then `used by` (every entry of every list and the deny list, with list, index, shell, typed or exact, and its FULL expansion before and after), and `widens: yes/no`. An unused new alias says "no entry uses it: no command is allowed by this change" |
| `machine allowed <machine>`, Allowed page | entry as signed plus `= <expansion>` and the alias section (definitions, use counts). `allowedByShell` (`allowedView.ts`) gets a tag `alias` next to `typed` |
| Requests (`machine requests`, page), notices | `command` as sent (alias form) AND `expanded`. Computed on the target, so `requests-list` answers and notices gain an optional field; `requestNotice.ts:99` refuses unknown fields, so an older recipient refuses the frame: update hint, as for earlier optional fields (not tested here) |
| Notices of OTHER machines, renewal lines, history (#379) | Read time, never stored, never in the notice frame (`FIELDS` strict, an expansion asserted by a target is unverified). A notice is expanded by the recipient with the last policy it signed for `notice.machine` (the base of `admin allow`): `expanded` in `--json`, `expands to:` in the CLI block, `= <expanded>` in the page Command cell. Alias absent from that policy: `<@x> is not defined in the last policy signed for <machine> (vN): see machine requests <machine>`; no policy stored here: `cannot be expanded here`. The entry of a renewal gets `renewalExpanded` on the ROW (not a key of the renewal: an older reader would drop it). A refused row whose alias is gone: `<@x> is not defined in the policy in force`. History, `machine log`, `requests --history` and the Activity row show `= <expanded>` read from the audit `accepted` line (what ran then) |
| Allow of a held request | the dialog tokens show a special type `alias` (chip with the expansion in the dsl-ui Tooltip) and the line `follows <@flow>: if the alias changes later this entry changes with it`. It signs the request string as sent (alias form) |
| Audit `accepted` (`peerService.ts:1403`) | `command` as sent, `template` if typed, plus `expanded` and `aliases: [names]` when any alias was used. The line grows by at most 2048 characters; `recordStrict` unchanged |
| Caller (`machine run`, run log) | what the caller typed; never the expansion (decision 82 stores the command as typed) |

## 6. Widening and revocation

- A definition is part of the signed body, so every change is signed by the admin key (mode `admin`) or the local policy key (mode `local`) with a compare-and-set base version: hard rule 4 holds without a new case.
- Change of an existing alias: widens every entry using it (the entry now runs other text). Add of an alias: widens nothing by itself (an unused alias only gives a second spelling of commands an entry already allows). Both need the signature because they are body edits.
- The approval must show every use (section 5): that is the only protection against a one-line change retargeting twenty entries.
- Removal of an alias that is used: refused, naming the entries and the exact `machine admin allow <m> --remove --index N` lines; no cascade in phase 1. Removal of an unused alias is a signed restriction.
- No unsigned revocation path exists, as for any entry. Emergency: the existing peer revocation (hard rule 4) or a deny entry (also signed).
- An alias edit in the same document as the entries that use it is allowed (one signature).

## 7. CLI

`machine admin alias` is taken: it manages NETWORK aliases (machine names, decision 116, `cliHelp.ts:89-100`, `aliases.ts`). To avoid confusion the new group is `cmd-alias`, and its help and messages always say "command alias". `machine admin alias --help` gets a line `command aliases (<@name>): machine admin cmd-alias`.

| Command | Effect |
|---|---|
| `machine admin cmd-alias set <machine> <name> <text>` | `<text>` is ONE quoted argument, taken verbatim (several arguments are refused with the fix). Shows the approval (section 5), asks y/N, then the passphrase |
| `machine admin cmd-alias rm <machine> <name>` | refused while used |
| `machine admin cmd-alias list <machine>` | definitions and uses, no passphrase |
| `machine policy cmd-alias set\|rm\|list <name> [<text>]` | the same for a machine in mode `local` (as `machine policy allow`) |
| `machine admin allow <machine> -- '<@flow> show <id:name>'` | unchanged command; the text must be quoted for the user's shell (`<` and `>` are redirections), and the CLI prints that hint when the text holds `<@` |

Allow-set manifests (#374) may carry `<@name>` in an entry text. The manifest keeps the ALIAS form only (it is what the digest covers, what the target stores and what is signed); it may PROPOSE definitions (#388, below) but an entry never carries one, and the table checked is the signed one (`aliasTableProblem`: no alias in an alias, no `<label:type>` in an alias text, one pass).

| Where | Table used | Behaviour |
|---|---|---|
| `machine batch-allow --check` (offline) | none | shape only (kind from the line the text stands for, glued or reserved tokens refused); prints `not expanded` and an `[info]` line that names the next step, `machine batch-allow <machine> --manifest <file> --status` (shows the expansion, creates nothing), never a guessed expansion |
| `machine batch-allow --status` and the submit answer (#377) | the target's installed policy, computed BY THE TARGET | each entry that names an alias carries `expanded` (the full line) in the ack; the CLI prints `expands to:` under it, `--json` has `expanded` on the entry. With no stored set, `--status` of a manifest with alias entries answers a preview (no `setId`, nothing created, the CLI says `preview`); an unknown alias is refused at `--status` too (same `unknown-alias` and fix) when no set is stored; a stored set answers the entry with the note and no expansion |
| target, when the set is sent | its installed policy | unknown alias: refused at once (`unknown-alias`, fix `machine admin cmd-alias set <machine> <name> "<text>"`), nothing stored. Later reads: an alias that vanished leaves the entry `waiting` with that note, never allowed |
| target, entry state | same | exact: `authorize` (expansion both ways, deny list included); typed: same template compared on the expansion |
| admin `allow-set`, `requests`, Requests page | the last policy signed for the target | each entry shown in alias form AND `expands to:` in full; an alias missing there makes the entry `refused` (not tickable, fix named); the safety checks of `allow` (path tokens, unsafe warnings) run on the expansion in the CLI; signed in alias form in ONE body that carries the same table |

### Proposed definitions in a manifest (#388)

The owner works only in the app-module, so a manifest may carry `aliases: [{name, text}]` (top level, at most 32, optional). Nothing is defined by it: it is display data until an admin signs a body that carries it (hard rule 4).

| Where | Rule |
|---|---|
| parse | shape strict (unknown subkey refused); names, texts, duplicates, limit by `aliasTableProblem` (no second validator); in the digest, wire and `allow-sets.json` (strict reader re-checks the digest) |
| conflict | a name the target defines with ANOTHER text is refused at submit and `--status` (`alias-conflict`, fix `machine admin cmd-alias set`: a changed meaning would widen existing entries silently); same text = no-op, not reported as proposed |
| entries | may use a name defined only by the manifest; `--check` expands it and says `defined by this manifest`; names defined by neither stay "not expanded" offline |
| target answer | entry result gains `proposed: [names]`, `expanded` is read with current table + proposals; such an entry waits and is never in force; later read: name now defined with another text = `refused` with the fix |
| admin (CLI `allow-set`, Requests page card and batch dialog) | each proposed definition is a ROW of the same list as the entries (D-alias-as-entry-row: checkbox, `Alias` badge, `<@flow> = text`, `used by entries 1, 2`; CLI: a line of the block). Signed = the definitions a picked entry uses (ticked and LOCKED while any ticked entry uses it) PLUS the ones ticked alone (page checkbox, CLI `--aliases <names>`): table = current + those, sorted, ONE v5 body, one signature. An alias signed alone marks no entry declined (the set keeps waiting: entries come after it). A name the policy defines with the same text is not a row (the entry line says `already defined`); another text is a refused row (`cannot be allowed`, fix `cmd-alias set`). The current table is re-read at signing: a name that now exists with another text refuses the signing; two selected sets proposing one name with different texts cannot be signed together |
| signer | the summary lists each added definition in full as `new since version N` with `used by` lines and the `expands to` of every entry; an unknown body version is still refused |
| older target | refuses the unknown key (`bad-manifest`): update it first |

**Order rule (D-alias-order): an entry that uses an alias is never allowed BEFORE its alias**: after it (the alias is in the signed table) or at the same time (the same signed body). Enforced where a body is built (`nextPolicyBody*`, `entryFromText` with the table, batch, renewals, webcrypto copy: unknown alias refused with the fix) and where it is read (`assertPolicyBody` at signing and in `applyPolicy`, the only install path: the whole document is refused); removing an alias that an entry uses is refused (`in-use`). Pinned in `policyAliasEdit.test.ts` and `policyEditProposals.test.ts`.

Built: core (`nextPolicyBodyMany` takes definitions with no entry, `planSetAliases`, `aliasesToSign` with explicit names, `parseAliasPick`), CLI (`--aliases`), page backend, page lib and components, webcrypto copy and summary (an added definition no entry uses already reads `it allows nothing by itself`). Not seen in a browser or the extension popup; no page scenario for it.

## 8. UI impact

| Page | Phase |
|---|---|
| Allowed (read-only): alias chip, definition and expansion Tooltip, `used by` | 1 |
| Requests: alias form plus expansion; Allow dialog type `alias` | 1 |
| Alias editor (set, remove, approval with uses) signed in the browser: port of the edit into `machine-webcrypto/src/policyEdit.ts` with equivalence tests against core | 2 |
| Browser signer extension: must render and refuse unknown body version 5 loudly (`browser-signer-extension.md`; not verified how it reacts to an unknown version) | 2, before the editor |

## 9. Test plan (TDD, red first)

1. `commandAlias.test.ts`: every row of section 3 (position 1, middle, last; glued, quoted, `<@x:y>`, upper case, empty name, `<@>`, nested text, recursion `a` -> `<@b>`, 8 and 9 uses, 2048 and 2049 expanded, 512 and 513 text, single-space rule).
2. Validation: unresolved, duplicate, malformed, v4 body with `aliases` refused, v5 without aliases refused, `<@` stray in a legacy exact entry named at signing.
3. Parser on the expansion: typed entry with alias supplying the program, quote or `$` in alias text refused for typed and accepted for exact, `ps` `@`, placeholder shape across the join, 8 placeholders after expansion.
4. Matching: request alias form against entry spelled out and the reverse; typed value position; deny alias vs spelled-out request; first-allowed-wins and shadowing unchanged; counter keeps its key when the alias text changes.
5. Safety: `pathPrefixRefusal` and `unsafeTypedWarnings` on `<@x>` entries give the same result as on the spelled-out entry (property: expand then check); `node <script> worker --command` warns.
6. Wire: v1-v4 reader (`readsUpTo: 4`) refuses a v5 body with the update hint; lowest-version rule (no aliases -> unchanged versions); constructors keep `aliases` (5 sites, equivalence core vs webcrypto, random sequence like the existing seeded test).
7. Gate: nothing but `decision.command` reaches the launcher; a fake runner records the exact string; end to end per shell (`sh`, `bash` first) with the real `sh`.
8. Disclosure: caller text for defined-but-unlisted equals the text for an ordinary not-listed; unknown alias names the fix; expansion never in a caller frame.
9. Audit, requests, notices, allowed view: alias form and expansion both present; older-recipient notice refusal message.
10. CLI: `cmd-alias set` shows uses, widening, expansion, asks before the passphrase; `rm` of a used alias refuses with the removal lines; multiple text arguments refused; manifest `<@` accepted in alias form (#374, section 7), glued or reserved forms refused.
11. Real target check before the doc quotes real paths: the owner's `node` + `flow` and `sbx` entries run through `sh -c` from the daemon (not run today).

## 10. Phasing

| Phase | Content | Note |
|---|---|---|
| 1 | core (`commandAlias`, validation, body v5, expansion in `authorize` and `peerService`), safety checks on expansion, CLI `cmd-alias`, audit, `allowed`, requests view, Allowed and Requests pages read-only | Do NOT ship the daemon half without the signing summary: an alias without its approval view is the silent-widening case. Both ship together or neither |
| 2 | browser alias editor, extension rendering, `rm --and-entries` (remove an alias with its entries in one document), webcrypto port | needs the extension check first |
| 3 | parameters `<@name:...>` | NOT decided; syntax stays reserved and refused until then |

## 11. Open questions

1. Match on the expansion both ways (recommended: one executed string, no surprise, deny cannot be bypassed) or strict alias-form-only (a request must use the same spelling as the entry)?
2. Allow of a held alias request: sign the alias form (recommended: readable, the dialog warns it follows the alias) or the spelled-out expansion (frozen, immune to later alias edits)?
3. Unknown alias: loud actionable refusal naming the missing alias (recommended, P-2; a trusted peer can probe alias names, which carry no right) or the uniform `not-listed`?
4. One text per name per machine for all shells (recommended; use `flow`, `flowps` if a Windows form is ever needed) or a text per shell?

Wire (#377): `allow-set-ack` entry gains the optional `expanded` (printable ASCII, 1 to 2048 characters, only when the alias is defined; never stored, never signed, never a definition write). A caller built before #377 cannot send an alias manifest, so it never receives the field; a build between #374 and #377 refuses the ack (strict entry keys): `machine cli update`.

Disclosure of `expanded` (T-146c): the frame `allow-set-request` is accepted only from a registered peer (directory lookup by the authenticated key), signed by that peer, rate limited (`allowSetLimiter`), and the answer covers only the alias names the caller wrote in its own manifest. It DOES leak something new: until now a caller received no alias text (T-146), now any registered peer can read the text of any defined alias by naming it, with no right on the machine. Accepted by the owner's decision #377; the alias text follows the no-secret rule of the allow list (hard rule 8).

## 12. Built (phase 1, 2026-12-20)

- Core: `commandAlias.ts` (validation, one-pass `expandAliases`), policy body v5 (`aliases`, `deny` optional in v5), ONE expansion point in `authorize` (request and entries, allow and deny); `Decision.command` is what runs; unknown alias refuses loudly (`unknown-alias`, not held, not notified); `invalid-alias`; `nextCommandAliasBody` (an alias in use cannot be removed, `in-use`; a changed alias in use is `widens`).
- Safety: `allowSafety.ts`, `policyEdit.ts`, `unallowableCommand`, manifests (#374: accept `<@name>`, check on the expansion); `<@name:...>` is reserved and refused.
- CLI: `machine admin cmd-alias set|list|remove`, `machine policy cmd-alias ...`, use in `admin allow`/`block`; every approval text shows `expands to:`; `allowed`, `requests` (text and --json `expanded`) show both forms; the audit `accepted` line adds `expanded` and `aliases` only when one was used.
- Signing surfaces: webcrypto and extension summary show each definition in full, the uses, and flag a changed alias as widening; the Allow dialog says the entry follows the alias.
- Pages: Allowed (read-only definitions, uses, expansion under the entry), Requests (alias form plus expansion).
- Allow of a held alias request signs the alias form. Open questions of section 11 were decided as recommended.

#377 built: the target answers `expanded` at `--status` and submit, CLI `expands to:`, `--check` names the next step. Not built: the `expanded` field of notices (`requestNotice.ts` FIELDS is strict, an older recipient would refuse the frame), a combined alias+entry edit, the browser alias editor, `rm --and-entries`, `<@name:...>` parameters (phases 2 and 3). Gap, narrowed by #374: the path-token refusal and unsafe warnings now also run in `machine admin allow-set` (on the expansion); they still do not run on the target or in the browser (Requests page) signing. NOT verified: a real target through `sh -c` from the daemon (item 11 of the test plan), real browser rendering of the pages.
