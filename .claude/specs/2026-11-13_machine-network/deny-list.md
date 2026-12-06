# Deny list in the signed policy

**Status:** v0.2, 2026-12-05 (todo #119, decision 128). Stage 1 (core, webcrypto twin: `da68a19`) and stage 2 (CLI, daemon, on-disk file) are built; the Allowed page edit and the webcrypto signing dialog (stage 3, P2.9) are NOT. Q1 yes, Q2 accept, Q4 unused with warning are decided and built. Implemented in stage 2: DL-1, DL-7 (CLI: `admin allow`, `policy allow`), DL-8, DL-9 (no flag), DL-10 (`policyWeb` base reads both files), DL-11, DL-12, DL-13 (size line in `admin block` and `admin allow --list`; NOT in the signing review of `admin allow`; none for local mode, no sealed document), DL-14, DL-16, a2 (`admin allow`/`admin block`; not `admin distribute`), a3, a4, test plan 5 (partly), 10, 13, 14, 15, 17, 18 (CLI and daemon answer; no page), 19. Not built: DL-15 page, test plan 7 for `allowFlow`, 9 (page), 11, 12 (readers `machine log`, Activity cause text unchecked), 16 (real `buildDocument`), 20. The facts below were read from code at commit `ddeb0bb` (`policy.ts`, `policyEdit.ts`, `network.ts`, `peerService.ts`, `document.ts`, `cliHelp.ts`, `parityMap.ts`); nothing was run. "Not grounded" lists what was not verified.
**Idea (user):** a request is checked against a DENY list first: a match is refused at once (no hold, message names the entry and its optional reason); else an allow entry with calls left; else held.

## 1. Behaviour

| Step | Check | Outcome |
|---|---|---|
| 0 | frame integrity, signed input hash, declared-input rule (`peerService.ts`, before `check()`) | unchanged; refuses first, so a malformed request never learns of the deny list |
| 1 | `authorize`: `invalid-request` (shell, 1-2048 printable ASCII) | unchanged |
| 2 | NEW: first `deny` entry for which `entryMatches(entry, request, platform)` is true | refused `deny-listed` at once |
| 3 | allow match of the list that applies to the peer (own list replaces default), expiry, `maxCalls` | unchanged |
| 4 | no match | `not-listed` / `no-policy`, held when the caller waits (unchanged) |

- One matcher: `entryMatches` decides for allow and deny, so the two cannot disagree on what a text means.
- A deny hit records no call (no counter), starts no hold, sends no notice, takes no hold slot.
- A request held when a deny is installed: the 1 s re-check (`check()`, `peerService.ts` hold loop) returns `deny-listed`, which is not in `HOLDABLE_REASONS`, so the hold ends with that refusal.

## 2. Data model

| Item | Rule |
|---|---|
| Body field | optional top-level `deny: DenyEntry[]`, omitted when empty |
| `DenyEntry` | `{ shell, command }` (exact) or `{ shell, template }` (typed), plus optional `reason`; NO `limits`, NO `input` |
| `reason` | printable ASCII, 1 to 120 characters (`checkDenyReason` rules, own bound), typed by the admin, no secret by contract (the caller reads it, the audit log keeps it) |
| Body version | `policyBodyVersion` returns 4 iff `deny` is non-empty; otherwise the lowest of 1 to 3 as today (a network that never uses deny keeps old targets readable) |
| Per list | machine-wide: applies to every peer, wins over the default list and over every own list |
| Bounds | at most 50 entries (`MAX_DENY_ENTRIES`), duplicates refused like allow (`canonicalEntry`), 2048 characters per text, typed rules of `typed-parameters.md` |
| Validation | `assertPolicyBody` knows `deny` and `v` 4; `POLICY_MAX_VERSION` becomes 4; `machine-webcrypto/src/documents.ts` has the same constant and function (twin) |

## 3. Decisions (all reversible unless an open question says otherwise)

| # | Decision | Options | Choice | Reason | Reverse |
|---|---|---|---|---|---|
| DL-1 | Words | verb `deny`; verb `block` | list = "deny list", wire field `deny`, CLI verb `block`, refusal reason `deny-listed`, UI "Blocked" | `deny` is taken: `machine requests --deny <id>`, reason and run code `denied`, outcome `denied`, route `/deny` (`hold.ts`, `runOutcome.ts`, `activity.ts`, `parityMap.ts`) all mean "the owner refused this held request once, unsigned". Decision 16 already says "allow, block" | rename the verb in `cliHelp.ts`; the wire field and reason are the irreversible part (Q3) |
| DL-2 | Scope | machine-wide only; per-peer `denyPeers` too | machine-wide only | restricting one peer is already expressible: an own list replaces the default, so omitting a command restricts. A deny kept only in the default list would be bypassed by any peer that has an own list (`effectiveList`) | add `denyPeers` in a later body version |
| DL-3 | Entry form | exact only; same forms as allow | same forms (exact, typed) | user request; one parser (`parseEntryText`, `assertSignable`) and one matcher | none needed |
| DL-4 | No `limits` on a deny | allow `expiresAt`, `maxCalls` | none | an expiring deny widens by the clock without a signature (breaks hard rule 4); a counter has no meaning | allow `expiresAt` only with a rule 4 amendment |
| DL-5 | No `input` on a deny | declare stdin | none | the deny judges the command text only; the payload is never read for it | none |
| DL-6 | Deny beats allow, no override | allow wins when more specific | deny always wins | user request; no precedence rule to explain | none |
| DL-7 | Allow of a denied command | sign it silently; refuse | refuse at signing: `<shell> "<cmd>" is blocked on <m> by deny entry #n (reason: ...): remove the block first (machine admin block <m> --remove --index n)`; also for the Requests page Allow and the batch Allow | an allow that can never run is a false sense of completion (P-2). Typed allow: checked with the accepted examples of `templateExamples`, a sample, not a proof | drop the check; the runtime result is unchanged |
| DL-8 | Signing review shows the overlap | none; show | `machine admin block` lists the allow entries of that machine the new deny matches (exact: by text; typed: by `templateExamples(...).accepted`), and the same text allowed under another shell ("not covered: add --shell X") | a typed deny whose types are NARROWER than an allow entry leaves values uncovered (matching is a whitelist, `typed-parameters.md` V2); the deny is per shell (`entry.shell !== request.shell`), so `bash` stays allowed after a `sh` block | drop the lines |
| DL-9 | No `--all-shells` in v1 | add convenience | not added | writes up to 4 entries and 4x the budget (section 6); the overlap lines name the exact next command | add the flag |
| DL-10 | Every body constructor keeps `deny` | none | `nextPolicyBody` (`policyEdit.ts` l.208), `editedBody` (l.341), the `{...working}` spreads (l.267), the twins in `machine-webcrypto/src/policyEdit.ts` (l.175, 234, 308), `dsl-lib-machine/allowFlow.ts` l.492, `policyLocal.ts` l.346 stub | they build the body field by field: any editor not updated drops the deny list silently when the human only meant to allow or remove one entry (widening without the human knowing). Test in section 8 | none |
| DL-11 | Remove and add are signed, no unsigned deny file | local unsigned restricting file (like the held Deny) | signed policy only | a deny file is only safe if its removal is signed; an unsigned file can be deleted by any local process (an agent runs as the same OS user, P-5) = unsigned widening | none |
| DL-12 | Caller message names the entry | name nothing; name entry | names entry text (exact: the caller's own command; typed: the template as signed), the reason, the mode-aware fix | user request; T-03 delta in T-80; the reason is the admin's words, bounded and printable | drop the template (keep the shell and "a typed entry") |
| DL-13 | Limits and budget | none; bounds above | 50 entries, 120-character reason, size line on `--list` and in the signing review, warning at 80 percent | section 6 | change the constants |
| DL-14 | CLI surface | `allow --deny`; `block` verb | `machine admin block <machine>`, `machine policy block` (mode local); list in `allow --list` and `allowed`; no `block --list` | `allow --deny` reads as a contradiction and mixes two help texts. No alias, remote verbs stay top-level (`allowed` is read-only top-level), `machine cli` untouched | none |
| DL-15 | Page v1 | add and remove from the page | read-only display on the Allowed page; add and remove stay CLI (P2.9) | needs the webcrypto twin of the edit and a signing dialog; the display needs only the daemon answer | build P2.9 |

## 4. Threat questions

### (a) Old target, versions (fail closed)

What happens today (code):

| Path | Code | Today |
|---|---|---|
| New document reaches an old build | `applyPolicy` calls `assertPolicyBody`, returns `malformed` (`policy.ts` l.299-305). In `assertPolicyBody` the unknown-field loop (l.235-237) runs BEFORE the version test (l.241-245) | a body with `deny` is refused as `policy: unknown field "deny"` (no update hint); a build that knows `deny` but not `v` 4 would say `unsupported version 4 ... run machine cli update`. Refused = nothing changes: the OLD policy stays in force |
| Old build loads a stored policy | `loadPolicy` (`network.ts` l.561-575) verifies the signature only, never calls `assertPolicyBody`, returns `signed.body`; `authorize` reads `defaults` and `peers` only | FAIL OPEN: a deny-bearing `policy.json` read by an older build (after `machine cli rollback`, or a build downgrade) enforces the allow list and IGNORES `deny` |
| Old build edits that policy | `nextPolicyBody` / `editedBody` rebuild the body field by field | the next allow or remove signed there drops `deny` (the human sees no deny line in the difference) |
| Old admin build, record of a policy with deny | `readPolicyRecord` (`adminAllow.ts`) runs `assertPolicyBody`, fails: `not a valid policy record (...): delete it, the next policy is then built from nothing` | loud, but the advice is the wrong one for a deny-bearing record |

Delta:

| # | Change | Effect |
|---|---|---|
| a1 | `deny` only in a `v: 4` body; `v: 4` only when non-empty (section 2) | an old target REFUSES the apply (fail closed on the new document); a network without deny is untouched |
| a2 | New admin side: when a delivery answer is `policy refused (malformed)` or `unknown field "deny"` for a policy with deny, `formatDistribution` appends `<m> may predate the deny list: run machine cli update ON <m>; the block is NOT in force there until then (its previous list still applies)` | actionable text; direct delivery already prints the refusal cause (`directDelivery.ts` l.104-117) |
| a3 | Closing the load hole needs a change an old build already refuses: store a deny-bearing policy under a name the old loader does not read (`policy-deny.json`, `policy-local-deny.json`), and REMOVE `policy.json` of that line in the same atomic step. An old build then finds no policy: every command is `no-policy` (fail closed, loud) | Q1: ships or not. New build reads the deny file first, then `policy.json`; `policyFingerprint` (`policyMode.ts` l.69) and the state files include the new name; the file is re-verified on every load as today |
| a4 | The new `loadPolicy` also runs `assertPolicyBody` on a loaded body | a damaged or too-new body is a `problems` line and an EMPTY policy (refuses everything), never a silent partial reading |

Not fixable from here: an admin cannot know the reader version of a target offline (the address record has fixed keys, `ping` receives no version, decision 61); a policy sent through the relay inbox to an old target is refused only in that target's audit log (same limit as the typed and input policies of decisions 79 and 114). The signing output says "in force only once <m> has applied version N".

### (b) Removing a deny widens

- Every policy change is a full signed body (`signPolicy`), so adding and removing a deny need the signature of the mode: admin key in mode `admin`, local policy key in mode `local` (hard rule 4 as amended by decision 68). Nothing new is needed for rule 4; what is new is a prohibition: no unsigned deny, no expiry on a deny (DL-4, DL-11).
- Contrast: the held Deny of decision 81 is unsigned because it is one-shot and restricting; a persistent entry is not.
- Delegation versus local, by decision 68 as it stands: each mode has its own policy line (`policy.json` vs `policy-local.json`, separate counters). In mode `local` the admin-signed list, deny entries included, is "kept unused", so `machine policy local enable` ends the enforcement of the admin's denies. `policy delegate` ends the enforcement of the local denies (archived, the list is empty until the admin signs one: fail closed for allows). Both y/N prompts add one line naming the number of blocks that stop (DL-16 below). Whether admin denies should survive local mode is Q4.
- `machine admin block` on a local-mode THIS machine is refused as `admin allow` is; towards another machine the admin does not know its mode (decision 68): the target refuses a wrong-signer policy with `wrong-mode` / `wrong-admin-key` as today.

DL-16 (added here): both mode-change prompts print `N blocked entries stop being enforced`. Reverse: drop the line.

### (c) Interactions

| With | Rule |
|---|---|
| Hold (`hold-for-approval.md`) | `deny-listed` is not in `HOLDABLE_REASONS` nor `NOTIFIED_REASONS` (`peerService.ts` l.77-79): never held, no notice, no Allow offered; a held request is ended by the re-check (section 1); `isListed` (`requestsView.ts` l.61) already treats any reason other than `not-listed` and `invalid-request` as listed, so a denied command drops out of `machine requests` pending and of the Requests page |
| `cannot-be-allowed` (decision 123) | disjoint by construction: a deny text must pass `assertSignable`, so it never holds a placeholder shape; a request with such a shape cannot match an exact deny and fails every typed whitelist. The check runs only for holdable reasons (l.986), so the order is irrelevant. Tests pin it |
| Typed parameters | same matcher and whitelist; a lone `>` or `<` text is exact (decision 121) and can be denied. The narrower-type trap is covered by DL-8 |
| Stdin (`stdin-input.md`) | a deny has no `input`; the payload never changes a deny. Frame checks (hash, size, own-declaration rule) run first (step 0), so a request that breaks them is refused with their reason; `input-declaration-missing` needs a holdable reason and never fires for a deny |
| Session cap | a `refused` answer counts in the 20-refusal cap (`peerService.ts` l.346); a peer that loops on a denied command gets its session closed |
| Policy cap | section 6 |

### (d) Audit and what the caller sees

| Item | Content |
|---|---|
| Audit | one `refused` line (`refuse()`, `peerService.ts` l.469): `reason: "deny-listed"`, `shell`, `command`, `entry` (text as signed), `note` (the deny reason, when any), `input` size and hash when a payload came; never the payload or the policy. The text of the entry and the reason are admin text, as `held` carries a declaration |
| Readers | `machine log`, `machine requests --history`, Activity: outcome `refused` with the cause `deny-listed: <entry>`; `PENDING_REASONS` (`requests.ts` l.19) stays `not-listed`, `no-policy`, so nothing becomes pending |
| Caller text | `refused by <m>: deny-listed: <shell> "<command>" is blocked on <m> by its deny list (entry: <text>; reason: <reason>). Allowing it is not enough: remove the block first (the admin: machine admin block <m> --remove ...; on a machine that manages its own list: machine policy block --remove here)`. The target knows its mode, as `noPolicyMessage` does |
| `--json` | code `refused:deny-listed`, appended LAST to `RUN_CODES` (released contract, `runOutcome.ts`); a caller older than this prints `refused:other` and the same text |
| Exit | 255, as every machine-level refusal of `run` (decision 49) |
| T-03 | the caller learns the matched deny entry and reason, only for a command it already sent; a typed template is the one new thing (DL-12) |

## 5. Surfaces

CLI (names follow `cliHelp.ts`: no alias, `block` under the groups `admin` and `policy`, remote verbs stay top-level):

| Command | Behaviour |
|---|---|
| `machine admin block <machine> [--shell s] [--reason <text>] [--out <file>] -- <command...>` | builds the next policy (version + 1), shows the difference, the overlap lines (DL-8) and the size line, asks y/N and the admin passphrase, signs, sends like `admin allow` |
| `machine admin block <machine> --remove (-- <command...> \| --index <n>)` | the index is the one printed under "Blocked" by `--list`; removal shows `this WIDENS what <m> can run` |
| `machine policy block [--shell s] [--reason <text>] -- <command>` and `--remove` | mode local, local passphrase, installed locally; `--list` stays `policy allow --list` |
| `machine admin allow <m> --list`, `machine policy allow --list`, `machine allowed [<machine>]` | add a section `Blocked (wins over every allow)`: `#n shell text [typed] (reason: ...)`, after the allow lists; `--json` gets `blocked: [...]` |
| `machine admin allow` / `policy allow` | refuse an allow of a blocked command (DL-7) |

Allowed page (one paragraph): under each machine card a "Blocked" block with a `Blocked` chip per entry (shell, text, `typed`, reason as text), separate from the allow rows and above them; read-only in v1, no Remove button and no row selection (the batch remove must never receive a deny row); a machine whose policy has no deny shows nothing. `allowedLists` gains a sibling `blockedList(body)`; the page reads it from the same daemon answer.

Parity map (`parityMap.ts`, the test fails without these entries):

| Id | Entry |
|---|---|
| `admin block` | `{ kind: 'planned', item: 'P2.9 deny list', reason: 'signing a policy with a deny entry needs the webcrypto twin of the edit and a dialog; the Allowed page only displays it in v1' }` |
| `policy block` | `{ kind: 'planned', item: 'P2.7 policy mode local', reason: 'mode local signs with a local key the webcrypto package cannot sign with yet' }` |
| `allowed` | route unchanged (`/allowed`); note gains "shows the deny list" |

`app-module-parity.md` section 4 gets a P2.9 row (done with this spec).

## 6. Document budget (64 KiB)

- Cap: `MAX_DOCUMENT_BYTES = 64 * 1024` (16 KiB until 2026-12-06) applies to the SEALED signed document (`document.ts`); the sealed form is about a third bigger than the clear one (message at l.277). Admin mode only: mode local installs the body directly, limited by `MAX_BODY_CHARS` 512 KiB (`policy.ts` l.115).
- Use on 2026-12-05: policy v82 at 71 percent of the old 16 KiB cap (figure given by the user, NOT measured here); the cap is now 64 KiB, so about 4.7 KiB sealed, about 3.5 KiB clear, remain for everything.
- Cost of one entry in clear JSON: about 40 characters of keys and quotes + command + reason; sealed x 4/3 (arithmetic from the JSON shape, to be confirmed by the size test): 30-character command, no reason about 95 bytes sealed; with a 60-character reason about 175. So the 4.7 KiB hold about 50 entries without reason, about 27 with reasons, shared with every future allow.
- Limits: 50 deny entries, reason 120 characters (DL-13). They are NOT a guarantee that the document fits.
- At signing (`block` and `allow`): print `policy size: 11.6 of 64 KiB sealed (71 percent)`, `[warn]` from 80 percent naming the fix (remove allow entries, shorten reasons); above the cap `buildDocument` already throws; its text ("must be split or reduced") is replaced for a policy by `the policy for <m> is N bytes sealed, the limit is 65536: remove entries (machine admin allow <m> --list shows them) or drop the reasons of blocks`.
- Size order of defense: typed entries cover many commands per byte, so a deny prefers one typed entry to many exact ones (said in `--help`).

## 7. Other files touched by the code (list, not a design)

`policy.ts`, `policyEdit.ts`, `allowedList.ts`, `runOutcome.ts`, `requests.ts`, `activity.ts` (cause text); `machine-cli`: `peerService.ts`, `network.ts` (`loadPolicy`, `installPolicy`, a3), `policyMode.ts`, `adminAllow.ts`, `cliPolicy.ts`/`policyLocal.ts`, `cliHelp.ts`, `parityMap.ts`, `allowedView.ts`, `distribute.ts` (a2); `machine-webcrypto`: `documents.ts`, `policyEdit.ts`; `dsl-lib-machine`: `allowFlow.ts`, Allowed page; `app-module-machine`: `/allowed` answer, scenario seed.

## 8. TDD test plan (write first, see fail)

| # | Test | Where |
|---|---|---|
| 1 | deny exact beats a matching exact allow, a typed allow, and an unlimited allow; no counter recorded | `policy.test.ts` |
| 2 | typed deny: matches by whitelist; a value outside the whitelist is NOT blocked (documented), plus the narrower-type case | `policyTyped.test.ts` |
| 3 | deny shell `sh` does not block `bash`; the overlap report names the other shell | `policyEdit*.test.ts` |
| 4 | an own peer list does not escape the machine-wide deny | `policy.test.ts` |
| 5 | `policyBodyVersion`: 4 iff deny non-empty; removing the last deny returns to 1-3; an old reader (`readsUpTo: 3`) refuses a deny body (`applyPolicy` `malformed`), the message hint (a2) | `policy.test.ts` |
| 6 | `assertPolicyBody`: 51 entries, duplicate, reason 121, non-ASCII reason, `limits` or `input` on a deny, `deny` in a `v: 3` body: each refused with its fix | `policy.test.ts` |
| 7 | every body constructor keeps `deny` (core and webcrypto twins, `allowFlow`, spreads): property test over `nextPolicyBody`, `editedBody`, remove-many, renew-many, renew, local edit | `policyEdit*.test.ts`, webcrypto, dsl-lib |
| 8 | webcrypto vs machine-core cross vectors with a deny body (same bytes signed, same refusal) | `machine-webcrypto` tests |
| 9 | Allow of a denied exact and typed command refused at signing, CLI and page | `adminAllow*.test.ts`, `allowFlow.test.ts` |
| 10 | peer service: `deny-listed` at once with a wait (no hold, no notice, no Requests row), with a payload (frame checks first, then the refusal), session cap counts it; deny added during a hold ends it | `peerServiceHold.test.ts`, `runStdinCli.test.ts` |
| 11 | `cannot-be-allowed` and `deny-listed` never both: property over generated texts | `unallowableCommand.test.ts` |
| 12 | audit line fields; no payload or policy text; `machine log`, `requests --history`, Activity show the cause | `activity`, `requests` tests |
| 13 | caller text and `--json` code `refused:deny-listed` appended last; an older code table prints `refused:other` | `runOutcome.test.ts`, `cliNetwork` tests |
| 14 | downgrade (Q1): a deny-bearing install removes `policy.json`; a loader that does not know the deny file reads no policy | `network.test.ts`, `policyMode` tests |
| 15 | `loadPolicy` runs `assertPolicyBody`: a body with an unknown field gives a `problems` line and an empty policy | `network.test.ts` |
| 16 | size: a policy at 71 percent plus N blocks, the sealed size printed, the warning at 80, the replaced error above the cap (measured with the real `buildDocument`) | `document.test.ts`, `adminAllow*.test.ts` |
| 17 | mode change prompts print the number of blocks that stop; `block` refused in local mode on this machine | `policyLocal.test.ts` |
| 18 | `allowed`, `allow --list`, `--json`, Allowed page show Blocked; batch remove cannot select a deny row | `allowedList.test.ts`, page tests, `check:layout` before the page change |
| 19 | parity map: `admin block`, `policy block` entries; `cliHelp` lists them | `parity.test.ts`, `cliHelp.test.ts` |
| 20 | replication simulation: a deny document and a stale-base race still obey compare-and-set (decision 27) | `replication` tests |

## 9. Open questions

| # | Question | Why it is open |
|---|---|---|
| Q1 | Ship the fail-closed downgrade (a3): a deny-bearing policy stored under a new file name, `policy.json` removed? Yes: after `machine cli rollback` an old build refuses every command (loud, `no-policy`) instead of running without the denies. No: the old build keeps its allows and ignores the denies, documented in T-80, nothing else changes. Recommendation: yes. | New on-disk file names and a state where a rollback loses all rights until a new policy is signed: a contract once released |
| Q2 | Is "the block is in force only once the target applied it" enough, or must the admin get an acknowledgement (a new reply carrying the applied version, protocol and record contract)? Today no document type has one (decisions 61, 68). Recommendation: accept now. | A protocol field is hard to take back |
| Q3 | Confirm the wire names: `deny` field, body `v: 4`, reason `deny-listed`, run code `refused:deny-listed`, entry key `reason`. | Signed documents and released scripts depend on them (`RUN_CODES` contract) |
| Q4 | In mode `local`, must the admin-signed deny list stay enforced (a second signed line read next to the local one, a rule 4 amendment), or stay unused as decision 68 states for the whole admin list? Recommendation: unused (consistent with the work laptop requirement), with the DL-16 warning. | Rule 4 is the user's decision |

## 10. Not grounded

- The 71 percent of policy v82 and every sealed-size number in section 6 (not measured; the plan has the size test).
- Real behavior of the browser page, the Activity reader text for the new cause, and that the readers `machine log` and `requests --history` accept an unknown refusal reason without change (read in part: `PENDING_REASONS`, `isListed`; the rest is test 12).
- An old build's actual answer to a `deny` body (derived from the code order, no old binary was run).
- Inbox delivery to an old target: only its audit log shows the refusal; whether any admin-side view surfaces it was not found.
