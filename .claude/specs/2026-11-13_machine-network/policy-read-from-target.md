# Policy read from the target (the admin builds on the target's CURRENT policy)

**Status:** v0.7, 2026-12-24. D2 BUILT for the single Allow of a held request (`InlineAllow`): one unlock, the key signs the policy-read (`policyReadFlow.ts` `freshContext`), `POST /policy-read`, the policy is built on the verified base, read notes ride the result line; an unreachable or old-build target signs nothing and offers "Sign on the last verified copy without reading X" only when a copy is held (`ReadUnavailableError.canSignOnCopy`), next to "Read again and allow". `signAndSubmitSet` reads too, but the page allow-set goes through the batch flow (`submitBatchAllow`), so it is D3. Batch Allow and the Allowed edit show a loud warning (`unreadBaseWarning`: built on the copy held here, run `machine admin policy refresh`). Scenarios `requests-read-none|unreachable|old-build|stale` checked in a real browser. NOT built: D3 (batch, allow-set, Allowed edit read the target; `pinnedIdentity`); the early "already allowed" of a card still answers from the copy held here (said so in the sentence); batch dialog not checked in a browser. Earlier: v0.6, 2026-12-23. D split D1 to D4 (D-193-2). D1 BUILT: signer domain `machine/policy-read/v1` in `machine-webcrypto` (body validator, summary, decide row `widening: never`, parity test vs core), daemon command `policyRead` (`policyReadViaDaemon.ts`: verifies the browser-signed read, runs `fetchVerifiedBase`, unreachable or old build = a state `read: false` with the fix), route `POST /policy-read` (sensitive). NOT built: D2 (single Allow and allow-set reordered, notes, choice "sign on the last verified copy"), D3 (batch Allow, Allowed-page edit, `pinnedIdentity`; until then they keep the cached copy and must say so in the UI), D4 (scenarios, browser check); nothing in the page calls `/policy-read` yet. WP5 split A to D (D-193-1). BUILT: A `fetchVerifiedBase` (`policyBase.ts`), B `machine admin policy refresh <machine>` (`policyRefresh.ts`), C the CLI flows `admin allow | block | cmd-alias | allow-set | prune` (`editBase.ts`: probe, ONE unlock, read, verify, review, y/N, sign; an unreachable or old-build target is an explicit choice to sign on the last verified copy; `useDeliveryWake(undefined)` after an unreachable read so the delivery does not wake a second time). NOT built: D (page: `machine/policy-read/v1` signer domain in `machine-webcrypto` is REQUIRED because the passphrase and key live only in the browser, a backend route that forwards the signed read, `allow-context` reordered, `notes` shown; until D the page still builds on the copy held here), `policy refresh --all`, the audit line `policy-base-refreshed`, `machine allowed` / `--list` still show the copy without a "read at" age. Known costs of C: a passphrase is spent before an "already allowed" or "not allowed" answer (the base must be read to know), and a bad command text that needs the aliases of the policy (`<@name>`) is refused after the passphrase; a plain bad text, lifetime or reason is still refused before it. Earlier status: v0.3, MACH-174 / MACH-193. WP1 BUILT (decision 201: pending vs cache, no wire change, no document change). Frame WP BUILT (MACH-193): core types, signer, verifier, strict answer parser, `verifyFetchedBase` (checks 3 to 10), daemon handler behind `deps.policyRead` (wired in `daemonEntry.ts`), admin client `readPolicyOnPeer`. NOT built: the browser twin (`machine-webcrypto` signer domain), the wiring into Allow/Block/alias/set, `policy refresh`, review screen, cache replacement and legacy archive, the reachability probe and single unlock (check 1), texts (WP5, WP6). Until WP5 no command calls the client: the daemon answers, nothing asks. Closes the follow-up of decision 54 ("reading the policy back from the target"). Decision numbers below are proposals, to be numbered when accepted.
**Requirement (user, 2026-12-23):** the admin works from the target's current policy, fetched from the target, verified, built upon. The local record is a cache only. Copying records from another admin machine is not an option.

## 0. Facts read in the code

| Fact | Where |
|---|---|
| The base of an edit for a remote target is `policies/<uuid>.json`, "the last policy signed here"; none = version 0 | `adminAllow.ts:142` (`adminEditBase`), `policyWeb.ts:160` (`baseOf`) |
| The record is written BEFORE delivery, whatever the outcome (comment: "from then on it IS a signed version") | `adminAllow.ts:298`, `adminBlock.ts:132`, `adminCmdAlias.ts:122`, `adminAllowSet.ts:201`, `cliNetwork.ts:390`, `policyWeb.ts:427,433` |
| A body must satisfy `version == baseVersion + 1`; the target applies only `baseVersion == state.version` (stale-base) and `version > state.highestSeen` (rollback) | `policy.ts:371`, `policy.ts:462-471` |
| The target stores two files per line (`policy.json`, `policy-deny.json`), the higher version wins; local mode has its own pair and its own state | `policyMode.ts:27`, `policyWeb.ts:140` (`readInstalledPolicy`) |
| Peer frames: dispatched by `type` in `peerService.ts:1255-1280`; a frame whose dep is absent, or a build that does not know it, answers `refused` reason `unknown-message` | `peerService.ts:1274`, `requestsRemote.ts:64` (mapped to `peer-too-old` + fix) |
| `requests-list`: signed with the ADMIN key (`machine/requests-list/v1`), source = connection, target, nonce, <= 60 s, rate 30/min/peer, audit BEFORE the read, answer built by machine-core, frame cap 1 MiB minus 1 KiB | `requestsList.ts`, `peerService.ts:558-580`, T-39 |
| `requests-peek`: same read, unsigned, only for machines of the signed notice-recipients list | `peerService.ts:588`, decision 178 |
| The answer of `requests-list` carries the target's `policyMode`, remembered as display data | `peerModes.ts`, T-168 |
| Strict frames: an unknown field is an incompatible version (`bad-*`), never ignored | `peerService.ts:994-1001` |
| A page holds the unlocked admin key (non-extractable) for minutes; the CLI asks the passphrase once per command | decision 92, T-63 |

Contradictions found with the direction of the task (to fix, not new threats):

- `policyWeb.ts:291` and the six call sites above state that a signed-but-undelivered policy IS the new base. This is the bug (yoga6 v1..v4 for mac-m2, target at 55).
- Decision 54 text ("no record: assume the target has none, said in the output") and `app-module-parity` row 19 ("needs current record") become wrong for remote targets and must be rewritten in the same step as the code.
- `readPolicyRecord` tells the user to delete a damaged record by hand ("delete it, the next policy is then built from nothing"): the exact advice that produces the stale-base. It must say "run `machine admin policy refresh <machine>`".
- `admin allow-set` already spends a first passphrase before it knows the target mode (decision 200c); the same unlock must serve the fetch, the review and the signature (section 2).

## 1. The frame: `policy-read`

Read-only, one request, one answer, same family as `requests-list`.

```
request  { "type": "policy-read", "request": { "body": PolicyReadBody, "signature": base64url } }
body     { v:1, id, nonce, source, target, issuedAt, expiresAt }       // as RequestsListBody without `limit`
answer   { "type": "policy-read", id, now, mode, version, highestSeen, document? }
         or { "type": "refused", reason, message }
```

| Field | Meaning |
|---|---|
| `mode` | `admin` or `local`: the line in force on the target (`readPolicyMode`) |
| `version` | `state.version` of that line (0: none ever applied) |
| `highestSeen` | `state.highestSeen` of that line |
| `document` | present only when `mode` is `admin` and `version > 0`: the signed policy as the daemon enforces it now (higher version of the two files, as `readInstalledPolicy`), byte-for-byte `SignedPolicy`, no new format |

Decisions:

- **Who may ask: the ADMIN key only** (domain `machine/policy-read/v1`, verified against the target's pinned admin key, source = authenticated connection, target, nonce, <= 60 s, issued after daemon start). Justification: the answer is the full allow list including every per-peer list, which `requests-list` does not reveal (it shows what was REFUSED, not what is allowed). Disclosing it to every trusted peer (as an unsigned frame would) gives a compromised peer a map of what to try (T-03, T-28). Only an admin-key holder can need it, and it can sign. No `peek` variant: a notice recipient has no reason to build on it.
- Cost of that choice: the CLI needs the admin key unlocked BEFORE the fetch. One unlock per command serves the fetch, the review and the signing (section 2); the page already holds the key unlocked.
- Bounds: the document is at most 64 KiB (policy cap, T-103) so the answer is far under the 1 MiB frame; the client rejects a document over 96 KiB or a frame that is not strict (unknown field, wrong type) as `malformed-answer`.
- Rate: its own limiter, 12 per minute per peer (one per edit plus retries; no timer on the page: fetched on Allow/Block/alias/set actions and on `policy refresh`, never polled). Counts toward the 20 refusals that close a session. Audited on the target BEFORE the read (`policy-read`, source, id), like `requests-list`; no audit write = refused `audit-unavailable`.
- Local mode target: answers `mode: local`, `version`, no document. The admin cannot adopt a document signed by the local key (hard rule 4, decision 68) and the owner's list stays the owner's (less disclosure).
- Inconsistent store (`document.version != version`, unreadable file): answered `refused policy-store-inconsistent` with the file name and the target's fix; never a guess.
- Frame added only when `deps.policyRead` is present, so an older build answers `unknown-message` and the client maps it to `peer-too-old` with "update that machine with `machine cli update`" (same helper as `PEER_TOO_OLD_MESSAGE`). No silent fallback to the record.
- What the answer reveals beyond `requests-list`: the allow list (defaults, per-peer lists, deny list, aliases) and the counters of the two versions, to the admin key holder only. Same trust as the admin already having signed it.

## 2. What the admin verifies, in this order (machine-core, no I/O)

New pure function `verifyFetchedBase(answer, ctx)` returning `{ ok, base }` or a failure with `cause` + `fix`.

| # | Check | On failure |
|---|---|---|
| 1 | Reachability probe (handshake only, T-49) BEFORE the passphrase; the daemon's wake path is used when the machine sleeps | refuse before the passphrase: "mac-m2 is offline, its policy is read from it before any change. Start it, then retry. Nothing was signed" |
| 2 | Answer shape strict, `id` equals the request, frame from the connection to `target` | `malformed-answer`, names the peer build |
| 3 | `mode` is `admin`. `local`: not adoptable | refuse with the existing `mode-local` fix (`machine policy allow` on that machine, or `machine policy delegate`); the mode is also recorded in `peer-modes.json` |
| 4 | `version == 0`: `document` absent, base = nothing (version 0, empty lists). Version > 0 and no document: malformed | said in the review: "the machine has no policy yet" |
| 5 | `document.body.target` = target uuid (binding) and `body.version == version` | `wrong-target` / `inconsistent`, names both |
| 6 | Signature against the PINNED admin public key (`POLICY_DOMAIN`). Signed by another key id: say which (`adminKeyId`) vs ours | "signed by key X, this machine pins Y: that machine follows another admin, or was altered. Compare `machine admin key status` on both" |
| 7 | Body version supported (`<= POLICY_MAX_VERSION`) and `assertPolicyBody` | `unsupported-body-version` + "update THIS machine" (the admin side cannot rewrite what it cannot parse) |
| 8 | `notBefore`/`notAfter` are NOT checked as a base condition: they bound when a document may be APPLIED, and an installed document stays in force. Only the NEW document gets fresh dates | none |
| 9 | `highestSeen <= version`. If `highestSeen > version` the target was restored from an older copy: any new document (`version == base + 1`) is refused `rollback` there | refuse before the passphrase: "mac-m2 is at version V but already applied H once: a restored target needs local recovery (`getting-started.md`)". Nothing the admin can sign repairs it (format unchanged) |
| 10 | Versus the cache: fetched `version < cache.version` = target older than what we saw (restore, or a hostile older genuine answer) | warn with both versions and the age of the cache, build on the FETCHED base (harmless: compare-and-set at the target, T-170); never silently |

One unlock: the CLI unlocks the admin key after checks 1 and before the fetch, keeps the pair in memory for the command, signs the read request, verifies, shows the review, asks y/N, signs the policy with the SAME pair (as the page does through the key chip). A refusal after the unlock (checks 2-9) is still a passphrase spent; accepted: the target is online and reachable at that point, and the refusal names the cause. (Residual of decision 200c, closed for allow-set too.)

**Review screen (CLI and page) shows:** the base `version` and its source ("read from mac-m2 at HH:MM"), the entries that exist AFTER the change (not only the delta), and any pending local document (section 3). The signed body `baseVersion` is the fetched version, shown.

**TOCTOU:** between the fetch and the signature another admin may sign. The target refuses `stale-base` (decision 27); the message already names both versions. The window is the human review time; not narrowed further (P-6).

## 3. Cache semantics

Two files per target in `<configDir>/policies/`, both plain `SignedPolicy` (no format change):

| File | Written when | Role |
|---|---|---|
| `<uuid>.json` (the cache) | ONLY by a verified fetch of a higher or equal version (atomic replace), by the delivery acknowledgement of the document we signed (`installed` / `already-installed`), and by `installPolicy` on this machine | last verified state of the target, shown by `machine allowed` and the Allowed page with its age ("as of version 55 read at ..."); floor for check 10; never the base of a remote edit |
| `<uuid>.pending.json` | when we sign, before delivery | a signed document not yet acknowledged. Never a base. Holds the last one only: `{ signed, deliveredVia: 'direct'|'inbox'|'carrier'|'none', sentAt, outcome: 'pending'|'refused'|'installed' }` |

- A document sent through the inbox or a carrier MAY install later (T-125): pending is not "failed". The next edit is built on the fetched base; if the pending document has the same `baseVersion`, the review says "a policy signed here at T (version N+1) is still queued for X: whichever installs first wins, the other is refused stale-base". No hidden merge.
- Pending is resolved by a fetch: `fetched.version >= pending.version` and the fetched document is equal to it = `installed`; `fetched.version >= pending.version` otherwise = `superseded` (kept until the next signing, then replaced; the audit line `policy-base-refreshed` of the admin names `from`, `to`, `pendingOutcome`). A direct refusal (`install-refused`) sets `refused` at once.
- Legacy record (written by the old code, indistinguishable from a verified one): on the first fetch of that target, if it is not byte-identical to the fetched document it is moved to `<uuid>.archived-v<version>.json` (never deleted, project convention of decision 68), then the cache is replaced by the fetched one. Until a fetch succeeds, a legacy record is displayed as "unverified: signed here, not confirmed by the machine".
- Atomic replace only (`writeFileAtomic`, already used). A damaged cache is a `[warn]` and ignored (the fetch does not need it), never "delete it by hand".

**Repair of yoga6 without hand deletion**

| Machine | State now (from the task) | Repaired by |
|---|---|---|
| mac-m2 | record = v4 (earlier v1..v3 were overwritten in the same file), target at 55 | the first `machine admin policy refresh mac-m2` or the next Allow: fetched 55 > 4, v4 archived as `mac-m2....archived-v4.json`, cache = 55 verified, pending cleared as `superseded`. Rows "Refused" / "already allowed" are recomputed from the target's own states (they come from the target, `allow-set-request.md`) and from the new cache |
| thinkcentre | offline | same, on the first reachable moment; until then the Allow is refused before the passphrase with "offline", the stale record is shown as unverified |
| pc-wfollonier | mode local | no adoption: Allow/Block/alias/set refused before the passphrase (decision 200a, confirmed by the fetched `mode`). A legacy record there is left untouched (archived when the machine delegates back to admin and the first fetch succeeds). The held set there is approved only on that machine (decision 199) |

New read-only command for the repair and for checking: `machine admin policy refresh [<machine> | --all]` (unlocks once, fetches, verifies, updates the cache, prints `version`, `mode`, what was archived; offline machines listed with the fix). The page has the same action ("Reload policy") in the machine row, and runs it automatically before every Allow.

## 4. Threats in plain words (register rows T-169 to T-171)

| Case | Outcome |
|---|---|
| Hostile or stale target lies about its policy | A forged document fails the admin signature (6). An OLD genuine one is accepted as a base, and the new document built on it is refused at the real state by compare-and-set: a visible refusal, never an applied wrong policy. A target that lies "no policy" gets a document from version 0, refused the same way. A hostile target owns its own machine anyway (T-03 scope) |
| Replay of the read request | nonce, `source`, `target`, <= 60 s, issued after daemon start (as T-39 b) |
| Replay of an old ANSWER to a new request | the answer is bound by `id` (random per request, checked by the client); a captured answer for another id is `malformed-answer`. The document inside may be old: previous row |
| Forged document | cannot be built without the admin key; cache and fetched document verified on every read |
| Frame downgrade (old build) | `unknown-message` becomes `peer-too-old` with the update fix; the admin never falls back to the record for a remote target |
| Disclosure | allow list to admin-key holders only, audited on the target; not to peers, recipients or the relay (frame travels on the authenticated peer channel, never the relay, hard rule 11 unaffected) |
| DoS by size / flood | 64 KiB document, client cap, 12/min/peer, audit-before-read, counts toward the 20 refusals |
| Race with another admin | compare-and-set at the target; shown base version makes the message understandable |
| TOCTOU fetch to sign | same; the window is the review |
| Same-user process edits the cache or pending | not a base any more: the fetch decides; the cache is verified (signature, target) on read and only displayed |
| Review hides what changes | the review shows base version and the full resulting entries (test) |

## 5. Compatibility

- Admin machine AND target must run the new build for an Allow/Block/alias/set toward that target. Other combinations:
  - Old admin, new target: unchanged behavior (the old bug remains on that admin); the target ignores nothing, frame never sent.
  - New admin, old target: Allow is refused before the passphrase with "update `<machine>`: `machine cli update` on it" (check 1 with a handshake cannot tell the build: the `unknown-message` answer, after the unlock, does; one passphrase spent, said).
  - Target in mode local: refused as today.
- No change to the policy document, the signature domain, the inbox, the address record or `hello` (strict parser untouched, `policy-mode-exposure.md` D-1 B respected): only a new frame type behind a dep, and new files on the admin machine.
- `sign-policy <file>` (admin signs a prepared file) is unchanged and remains the offline/manual path: the operator chooses `baseVersion`, said in its output.

## 6. Work packages (TDD, smallest first; test names are the first red tests)

| # | Package | First tests |
|---|---|---|
| WP1 (BUILT) | Interim, no wire change. The cache is written only by an acknowledgement or a local installation; a signed policy is pending. With no cache the edit is NOT refused (user decision: no flag, no special mode, a new machine is never blocked): one sentence before the passphrase, in the review (CLI) and `notes` of `allowContext` (page): "This machine holds no copy of X's current policy: building on version 0 (empty). If X already has a policy it will refuse this change and tell its version." A stale-base refusal names both versions and the next step. Legacy records are migrated by the audit-log rule of decision 201 (d) | `a signed policy that the target refused leaves the cache untouched`; `a queued policy is pending, not a base`; `a legacy record ...` (4 delivery words x moved, 2 x kept); `says no copy BEFORE the passphrase and still signs on version 0`; `a stale-base refusal carries the target version and the next step`; sequential and concurrent allows (`policyRecord.test.ts`) |
| WP2 | Split cache and pending: `recordSignedPolicy` -> `recordPending`; acknowledgement and `installPolicy` write the cache; legacy handling and archive; fix `readPolicyRecord` advice | `a signed policy that the target refused leaves the cache untouched`; `a queued policy is pending, not a base`; `a legacy record is displayed as unverified`; `the archive keeps the old record and replaces the cache atomically` |
| WP3 (BUILT, MACH-193) | Frame `policy-read` (machine-core builder, signer, verifier, parser; daemon handler behind `deps.policyRead`; client; limiter; audit). Files: `policyRead.ts`, `peerService.ts` (`policyRead`), `policyReadView.ts` (the daemon reads both policy files, higher version wins; mismatch with `policy-state.json` throws with the file and `machine policy install`), `policyReadRemote.ts`. Tests: `policyRead.test.ts`, `peerServicePolicyRead.test.ts`, `policyReadView.test.ts`, `policyReadRemote.test.ts`. Audit line `policy-read` (source, id) is written before the read; the allow list is not copied in it. Daemon refusals: `no-admin`, `bad-signature`, `wrong-target`, `source-mismatch`, `expired`, `replay`, `rate-limited`, `audit-unavailable`, `policy-store-inconsistent`. Answer parser: mode, counters, document `{ body, signature }` only, over 96 KiB or unknown field = `malformed-answer`; a document with mode `local` or version 0 is malformed. Not mirrored in `machine-webcrypto` (`SIGNER_DOMAINS`): needed when the page signs the read (WP5) | `policy-read refuses an unsigned request / a request signed by another key / another target / another source / an expired one`; `answers mode local without a document`; `the second use of a nonce is replay`; `13th request in a minute is rate-limited`; `no audit write, no answer`; `an older build answers unknown-message and the client says peer-too-old`; `a strict parser refuses an unknown field and a document over the cap` |
| WP4 (BUILT with WP3, `policyRead.ts`) | `verifyFetchedBase` (checks 3-10; 1 and 2 are the connection and the parser), pure. Failure codes: `mode-local`, `inconsistent`, `wrong-target`, `wrong-admin-key`, `bad-signature`, `unsupported-body-version`, `invalid-document`, `restored-target`; each has `cause` and `fix`, every fix ends "Nothing was signed". Check 10 returns a warning, not a failure. Order: mode, version 0 / document, target, version, key id, signature, body version, body validity, highestSeen, cache | one test per row: `wrong target`, `another admin key names both ids`, `local mode`, `version 0 without document`, `body version above max says update THIS machine`, `highestSeen above version refuses before signing`, `older than cache warns and builds on the fetched`, `expired notAfter is accepted as a base` |
| WP5 | Wire it: `adminEditBase`/`allowContext` fetch (one unlock for read + sign), review shows base and result, pending warning, `policy refresh` command and page action, repair of legacy (mac-m2 scenario) | `offline target is refused before the passphrase with the fix`; `one passphrase for fetch and signature`; `the review lists the entries after the change and the base version`; `stale-base after a concurrent signature names both versions`; `refresh archives yoga6's v4 and caches the fetched 55`; `pc-wfollonier is refused before the passphrase on the fetched mode`; page: `Allow reloads the policy first` |
| WP6 | Texts in place (cause + next step in the row: banner, "Not delivered" row, Allowed page "as of version N read at T"), spec updates (decision 54, parity row 19, T rows, requests.md pointer), scenario `policy-base-stale` in the app module | `Not delivered row states cause and next step without Details`; `check:layout` run for the changed table |

WP1 is shippable alone (and unblocks the user from signing more poison); WP2 is needed before WP5 so that a failed delivery stops poisoning at once.

## 6b. Sequential approvals (user requirement, WP1)

Several approvals one after the other must each be built on the target's CURRENT version, never one already used.

| Case | Rule | Test (`policyRecord.test.ts`) |
|---|---|---|
| Delivered allow | the cache moves to the delivered version; the next allow is +1 again; "already allowed" and Refused rows read the cache | `a delivered allow moves the cache...` |
| Signed, undelivered | pending only; the next edit is built on the cache and warns (question 3); it is never resent by itself | `a queued policy is pending...`, `open question 3, interim` |
| Two edits on one base | the target refuses the second as stale-base; no fake version is recorded; re-running builds on the new cache | `two edits built on the same base...` |
| Several commands selected | ONE policy, ONE signature, version +1 once (CLI allow-set, page `prepareBatch`) | `adminAllowSet.test.ts`, `allowFlow.test.ts` |
| Late acknowledgement of an older document | never replaces a newer cache | `a late acknowledgement...` |

Still missing until WP3: a concurrent writer OTHER than this machine leaves the cache stale; the target refuses with its version (decision 201 c) and only the fetch repairs it.

## 6c. Decisions D-193-1 (task owner, reversible)

- Order of work: A (`fetchVerifiedBase`), B (`policy refresh`), C (CLI flows), D (page).
- Online target: the read is required for every path (direct, inbox, carrier, `--out`).
- Unreachable target: wake first (if a wake address is configured), then an explicit user choice, never automatic: sign on the last verified copy (version 0, said in words, when none) and deliver by inbox, carrier or `--out`, with "the target refuses if its version moved; re-sign after `machine admin policy refresh <machine>`". `--out` and the relay-free paths stay.
- Prompt order of the flows: unlock, read, review, y/N, sign (one unlock).
- A, as built: a pending document the target does not hold is moved to `<uuid>.archived-v<N>.json` (not unlinked); a damaged cache to `<uuid>.archived-damaged.json`; a cache of the SAME version but another document to `archived-v<N>`. A target older than the copy keeps the copy (`kept`, warning). B probes (a connection, closed), asks the passphrase, then reads on a second connection: an idle session is not relied upon while a person types.

- C, as built: the choice question is `Sign on the last verified copy without reading <machine>? [y/N]`, asked after the cause and before the passphrase; "no" signs nothing and names the wake/start step. Offered only when the target cannot ANSWER (`unreachable`, `peer-too-old`); a refusal of what it answered (mode local, another key, a restored target, a bad store) is never a choice. The review states `<machine> has no policy yet (version 0): this change builds from nothing.` after a read, and `This machine holds no verified copy of <machine>'s policy: building on version 0 (empty)...` on an unread, copy-less base. `--list` and `machine allowed` keep displaying the copy. `allow-set` reuses the unlock of its set read and does not probe again.

## 7. Open questions for the user

1. ANSWERED (user, 2026-12-23): no flag, no button, no special mode. An empty target is "version 0, empty", said in plain words before the passphrase; the fetch (WP3) makes it exact.
2. Offline target (thinkcentre): refuse always (recommended), or allow a queued edit built on a still-fresh verified cache with an explicit `--use-cache` flag showing its age. Recommendation: refuse in v0.1, revisit when carriers (`carriers.md`) are used in practice.
3. A pending document still queued for the same base: warn or block the new edit. NOT answered by the user. Interim: warn (`pendingNotice` in `policyRecord.ts`, one function: switching to block is one change; test named `open question 3, interim: ...`).
4. DECIDED and built (MACH-193): frame signed by the admin key (domain `machine/policy-read/v1`). Open to every trusted peer was rejected: it discloses the allow list to any peer.
