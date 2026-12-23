# Policy restrictions as signed increments (hybrid): design

**Status:** candidate v0.6, 2026-12-23. Spec only, nothing built. User DECISION (final, not to be reopened): HYBRID. Restrictions are isolated signed ops with no read before signing; allows and every widening are whole policies with fetch-before-sign. The ops are built, correctly.
**Changelog:** v0.6 after review 5. Write order starts with `highestSeen`; a real lock primitive is specified (the existing one has a takeover race); typed `deferred` reasons with the code change; a block dropped by `reads` keeps its reviewed expansion as an extra deny entry; loaders retry instead of failing on a transient mismatch; `resets` token has no expiry and is consumed only when its policy applies; `remove` on a peer without own list says "no effect now"; whole policy refused when retained blocks would exceed 50; caps lowered until measured; integrity rule is not presented as tamper detection; mode switch and no-base cases defined. v0.5: lock, no dedup, equivalence, `reads` with digests. v0.4: scope cut to restrictions.
**Citations:** `file:line` = read in this pass. "(option doc)" = `policy-deltas-option.md`. "(inference)" = not verified in code.
**Terms:** **op** = one signed restriction batch for one target. **Retained** = kept by the target until a whole policy reads it. **Fold** = effective lists from the base layer and the retained ops.

## 1. Summary

| Kind of change | Mechanism |
|---|---|
| (a) Restrictions: remove an allow entry, block (deny entry added) | Signed op. No read before signing, no base version. Commutes. Goes through the inbox to a sleeping target that is known to support ops |
| (a+) Unblock (deny entry removed) | Listed by the user under (a) but it WIDENS: open question 1 |
| (b) Allows and every widening, aliases, own lists, renewals | Whole policy, fetch-before-sign (`policy-read-from-target.md` packages 1 and 2): no flag, "this machine holds no copy of X's policy: building on version 0" (decision 201b, `_index.md:210`) |
| (c) Target asleep or too old for (b) | Wake first (known MAC); else inbox on the last verified copy with an explicit warning and a choice to proceed (answers open question 2 of `policy-read-from-target.md`, which recommended refusing; update that file, not done here) |

The user sees: removing or blocking never fails with "stale base" and works while the target sleeps; every other change is built on what the target really holds.

Caveat: ops reach a sleeping target only if its build knows them. An older build DELETES an unknown kind from the relay (`inboxLoop.ts:241-243,295-296`; `refuse()` acknowledges, `:247-253`). For a target not known capable a restriction goes as a whole policy (path (c)), not as an op (section 7).

## 2. Model

### 2.1 The op

New document kind `policy-op` (`DOCUMENT_KINDS`, `document.ts:27`; browser twin `machine-webcrypto/src/documents.ts`), new domain `machine/policy-op/v1`. The op is the sealed payload of an envelope, like a policy, with its OWN signature (inner signed op).

| Field | Meaning |
|---|---|
| `v`, `level`, `id` | format 1; op level needed (section 7); random 128-bit id |
| `target`, `adminKeyId`, `signer` | target uuid (`policy.ts:448-450`); pinned key id (`policy.ts:437`); signing machine (display only; one admin key everywhere, decision 177, `_index.md:186`) |
| `issuedAt`, `notBefore`, `notAfter` | admission window, default 3 days, at most 30 days (`document.ts:195`; the policy default is 7 days, `policyEdit.ts:32`); admission only, never re-checked at load |
| `items` | at most 32: `{ list, shell, text, action, expanded, scope?, saw? }` |

`list` = `defaults`, `peers.<uuid>` or `deny`. `action` = `remove` (allow lists), `put` (deny only = block), `unblock` (deny only, a+). `text` as signed (alias form kept). `expanded` = the one-pass expansion of `text` at signing, a plain line without `<@`, required on `remove` and `put` (2.4). `scope` (`remove` on `defaults` only) = `all` (default) or `list`. `saw` (`unblock` only) = ids of the blocks it lifts, or `base:<version>`.

### 2.2 Fold

Effective state = base layer (the last whole policy; empty when none, 2.10) with retained restrictions applied:

1. Restrictions commute and are idempotent: any arrival order, any duplicate, same state. No clock decides anything after admission.
2. **Equivalence:** a `remove` removes every entry of the affected lists whose text equals the item `text` OR whose expansion (current aliases, `entryExpansion`, `policy.ts:595`) equals the item `expanded`, same shell. A command still allowed by a non-equivalent entry (a typed entry that matches it) is reported `still allowed by <entry>`, never "removed".
3. **Own lists:** an effective list is the peer's own list when it has one, else the defaults (`policy.ts:580-583`). A `remove` on `defaults` with `scope: all` applies to the defaults AND to every own list holding an equivalent entry, including an own list a later whole policy creates or seeds from a stale copy, unless that policy reads the op. `scope: list` applies only to the defaults. Today `admin allow --remove` leaves own lists untouched and names them (decision 54); the signing review lists the peers whose own list holds the entry in the last read.
4. **`remove` on `peers.<uuid>` (review 5 MED7):** it applies to that peer's own list only. If the peer has no own list the effective list is the defaults (`policy.ts:580-583`), so X stays allowed for it by the defaults. The op is still admitted and retained (it applies if an own list holding X is created later), but the status says "no effect now: pc-q has no own list, X is allowed for it by the defaults of mac-m2; remove it from the defaults (scope all) or give pc-q an own list" and the signing step refuses the same case when the last read shows no own list.
5. A `put` deny is a block for every list. A `remove` of a key absent from the base is kept (a later blind whole policy could add it).
6. `unblock` loses to any block it did not name in `saw`.
7. NO per-key dedup: every distinct op is retained under its own id. Two removes of X by two admins are two ops; X is removed while either remains.

### 2.3 Whole policy against retained restrictions (`reads`, `resets`)

A whole policy built from a fetch (`policy-read-from-target.md` section 2) carries `reads`: one entry `{ id, sha256, notAfter }` per retained op it folded (`sha256` of the signed op as the answer returned it). New body fields: body version 6 exists only for `reads` and `resets` (lowest-version rule, `policy.ts:357-367`; an older build refuses an unknown field, fail closed). On applying P (after the usual checks, `policy.ts:419-473`):

- a retained op named with a matching `sha256` is dropped; a named op with another digest refuses P (`reads-mismatch`);
- ids stay `covered` until `notAfter` plus `DOCUMENT_SKEW_SECONDS` (`document.ts:38`), from the signed entry, so an op not yet retained is ignored when it arrives;
- ops not named stay on top of P: the restriction wins, and P's status says "N entries are not in force: removed by yoga6 at 14:31, which this policy had not read";
- **deny cap (review 5 MED9):** if `|P.deny|` plus the distinct retained blocks P does not read exceeds `MAX_DENY_ENTRIES` (50, `policy.ts:75`), P is REFUSED `deny-list-full`, naming the blocks: "read the list (`machine admin policy refresh mac-m2`), it returns the retained blocks; keep within 50". A blind policy never drops a block silently and the loader never builds an invalid body.
- the review (CLI and page) diffs P against the FOLDED read state and lists every restriction and block it lifts as a widening ("this lifts: remove X (yoga6), block Y (thinkcentre)").

**A block dropped by `reads` keeps its reviewed expansion (review 5 HIGH3).** P keeps a deny entry only in alias form, and a later alias change makes it block the new expansion only. Today an alias edit is a signed whole policy whose approval view lists the deny entries that use the alias and flags a change as widening (`command-aliases.md:79,90`), and removing a used alias is refused (`command-aliases.md:92`); that protects a deny kept by policy. What the ops add is the case where the op's `expanded` already differs from the current expansion. Rule: `buildReads` (client) adds, for every read block whose `expanded` differs from the current expansion of its `text`, a SECOND deny entry (the `expanded` text as an exact or typed entry without alias, counted in the 50) and the review says "block Y: keeps both the old and the new expansion". Validation of aliases in a deny entry is by `assertDeny` through `readEntryText(..., aliases)` (`policy.ts:254`, command-aliases.md:20 states it refuses an unresolved alias at signing and load; `readEntryText` itself not read).

**Attestation:** the target cannot prove the admin client read anything. One function in machine-core builds `reads` only from a verified `policy-read` answer (never from the outbox or `op-status`), and `baseVersion` must equal that answer's base version. Not enforceable against a modified client that holds the admin key.

**Signed reset (review 5 MED6):** if the store cannot be read, `policy-read` answers `store-damaged` with the op files found on disk (each signed, so ids and digests can be listed) and a random `resetToken` stored by the target (`policy-ops-reset.json`). A whole policy may carry `resets: <token>`. The token has NO time expiry (a policy that waits for its predecessor, `inboxLoop.ts:305-312`, would outlive any timer), is single-use, is CONSUMED only when a policy carrying it is applied (a refusal for another reason leaves it valid), and is replaced when a new one is issued (only the newest is valid). On apply the target moves the whole op store aside (`policy-ops.archived-<time>/`, never deleted: decision 68 convention, `_index.md:89`), applies P, starts empty. The review says "this drops every retained restriction of mac-m2 without reading them". Residual: the admin can only list what is on disk; whoever corrupts the state AND deletes an op file hides that op, which is the same-user-editor residual of 2.5, not something `resets` can see.

### 2.4 Deny and remove carry their expanded text

An entry whose alias cannot be expanded never matches (`matchesLine`, `policy.ts:617-625`); for a deny that is fail OPEN, and a hash cannot be expanded back (`matchDeny`, `policy.ts:642-654`). A deny item carries `text` and `expanded`; a request is blocked if the entry matches with the current aliases OR a pseudo-entry built from `expanded` and an empty alias table matches (same matcher). `expanded` is validated at admission (printable, at most 2048 characters, no `<@`, `MAX_COMMAND` `policy.ts:151`).

### 2.5 Retention, bound, integrity

- **Stored:** the inner signed op in `policy-ops/<id>.json`; apart state `policy-ops-state.json` `{ schema: 1, retained: [{id, sha256}], covered: [{id, until}], admissions: last 512, deferred: [{id, reason, since}] }`, kept apart like `highestSeen` (`policy.ts:402-404`). The envelope is discarded after admission: it lives at most 30 days (`document.ts:195`) and is refused `expired` after (`document.ts:412`). A policy has the same shape: only the inner `SignedPolicy` is stored and the loader checks the signature, not dates (`network.ts:539`, `loadPolicyFile` `:585-598`).
- **Effective retained set = valid op files not in `covered` and not in the current base's `reads`.** A valid op file NOT listed in the state counts as admitted (narrowing is always safe) unless covered: a lost state update cannot lose a restriction, a crash between file and state is repaired at the next load. **Re-planting (review 5 MED4):** a copied or archived valid op file placed back is adopted the same way, but the loader writes an admission-log entry `adopted-unlisted` (id, file time), an audit line, and the next `op-status` read returns it; the signer's page shows `applied late` (3.1). Narrowing only; never silent.
- **Re-verified at every load:** signature in domain `machine/policy-op/v1`, `adminKeyId` equals the pinned key, `target` equals this machine, sha256 equals the state when listed.
- **Integrity rule:** an op LISTED in the state whose file is missing or does not verify puts NO policy in force: every command refused, loudly, naming the file. **What this is and is not (review 5 MED11):** it detects accidents (a torn or restored directory, a partial copy, a damaged disk) and fails closed; it does NOT detect a same-user editor who changes both files, exactly as `highestSeen` does not (`policy.ts:402-404`; P-5 scope, `guiding-principles.md:24`). It is not presented as tamper detection; T-174 states the residual.
- **Loaders and writers (review 5 MED5):** loaders take no lock. The loader lists the directory, reads the files, then reads the state; if a LISTED file is missing or a file fails to read, it repeats the whole read up to 3 times (50 ms apart); only a mismatch that persists is the integrity failure. Writers delete op files only after the state no longer lists them, which makes the transient window the only one to retry.
- **Unreadable state:** an own reader returns `store-damaged` (never the `readJsonObject` throw, `network.ts:66-78`, which would stop the whole load without naming the way out). Recovery: `reads` for the files found, or `resets`.
- **Bound, no per-key dedup, no checkpoints (no resurrection by compaction):** `remove` ops: soft cap 64 retained (`[warn]`, status "sign a whole policy that reads them"), hard cap 256: the next is `deferred: store-full`. These are DEFAULTS until measured (review 5 MED10): a loader cost test of 256 signature verifications, run once with the user's approval (no loops), sets the final numbers; the daemon keeps an in-memory cache of verification results keyed by id, sha256 and mtime so a document arrival re-verifies only changed files (inference: `loadNetwork` is called per document, `documentApply.ts:138`). Deny puts: retained puts are admitted only while base blocks plus distinct retained puts stay at or under 50 (`policy.ts:75`), else `deferred: deny-list-full`. `covered`: capped at 4096, entries leave at `until`; at the cap a policy with `reads` is refused `covered-full` naming the date the oldest entry leaves. Nothing is evicted by a cap. Honest limit: past a cap "restrictions are always admitted" is false until a whole policy reads them; a restriction can always travel as a whole policy, which these caps do not govern.
- **Clock rollback:** a target whose clock goes back can re-admit a dropped op inside its window. It only narrows (T-180).

### 2.6 Admission outcomes and the code change (review 5 MED8)

| Outcome | Acked and deleted from the relay? | Reason, with the fix in the text |
|---|---|---|
| admitted | yes | none |
| `deferred` (kept, looked at every round) | no | `not-yet-valid`, `store-full`, `deny-list-full`, `store-damaged`, `store-busy` (lock timeout) |
| `waiting` (kept: whole policy ahead of the target, `documentApply.ts:176-186`, `inboxLoop.ts:305-312`) | no | `waiting-predecessor`, also for a policy carrying `resets` |
| `refused` (acked, deleted, `inboxLoop.ts:247-253`) | yes | `malformed`, `bad-signature`, `wrong-target`, `wrong-mode` (`policy.ts:437-438`), `expired` (`policy.ts:459-461`), `unknown-level`, `wrong-admin-key`, `reads-mismatch`, `deny-list-full` and `covered-full` (policies) |

Deferred reasons DO NOT exist in code today: `documentApply.ts:159,173` map only the not-yet-valid case (by regex on the message) and `inboxLoop.ts:299` hardcodes `keep(... 'not-yet-valid' ...)` for the whole `deferred` case; any other failure falls to `status: 'error'` (`documentApply.ts:193`), which `failed()` reports every round without acknowledging. Code change: the `deferred` result carries `reason` (a closed union); the applier throws a typed `DeferredError(reason, message)` from the op store instead of matching text; `inboxLoop` passes `result.reason` to `keep()` and to the audit event; tests for each reason. A deferred op is recorded in `deferred` of the apart state so `op-status` answers `deferred:<reason>`. The relay drops a document after 30 days: a deferred op that is still deferred at `notAfter` or at relay expiry is gone; the admin's row turns `expired` with the last known reason ("not applied: mac-m2 held it 3 days: store-full"), never silent.

### 2.7 Writers and the lock (review 4 CRIT1, review 5 HIGH1, HIGH2)

`installPolicy` takes no lock (`network.ts:517-545`) and is called from separate processes: `adminAllow.ts:299`, `adminAllowSet.ts:216`, `adminBlock.ts:149`, `adminCmdAlias.ts:137`, `cliNetwork.ts:735`, `policyLocal.ts:432,515,576`, and the daemon (`documentApply.ts:76`). Rule: one lock `<configDir>/policy-store` around EVERY writer of the policy line (installPolicy, op admission, `resets`, the state reads that precede a write).

**The existing primitive cannot carry this.** `withFileLock` (`fsutil.ts:80-120`): a lock is stale when older than 30 s OR its holder pid is dead (`:100`), and two waiters that both see it stale both call `removeQuietly(lockFile)`; if A unlinks and creates a fresh lock, B's later unlink removes A's FRESH lock and B creates its own: both hold it. The mtime is written once at creation, so a live holder past 30 s is taken over. Requirements for the policy-store lock (an upgrade of the primitive, which also fixes its current user, the revocation `seen` file, `network.ts:485-489`):

1. A live holder is never taken over: no age rule. Critical sections are short and bounded (no network, no prompt inside); a waiter that times out fails loudly (CLI) or defers (`store-busy`, daemon).
2. A dead holder (pid not alive) is taken over by ONE contender at a time: the takeover is guarded by `<lock>.takeover` created exclusively; the guard holder re-reads the lock file, confirms it still carries the SAME owner token it judged dead, only then unlinks it and creates its own with an exclusive create; others wait on the guard and re-evaluate (they will see a live token and not unlink).
3. The lock file holds `{pid, token}`; release removes it only if the token is still ours.
4. Two variants: synchronous (CLI) and asynchronous with `await` between attempts (daemon): today the wait is a synchronous `sleep(20)` loop of up to 5 s that would block the daemon event loop per document (INFO). The critical section stays synchronous and short.
5. Unit tests with an injected pid-liveness function and clock reproduce the double-takeover and the live-holder-steal interleavings deterministically (no stress run).
6. A guard left by a crashed taker is stale by the same dead-pid rule; this is the one residual (a crash between guard creation and release), loud on timeout with the file named.

**Write order, whole policy P (inside the lock; review 5 HIGH1):** (1) raise `highestSeen` first, leaving `version` unchanged (state file as `network.ts:531-534`: "highestSeen first, a version once started can never be applied again"); (2) write the base file under the name of 2.8; (3) write `policy-ops-state.json` (`covered` += `P.reads`, `retained` minus them, `resets` consumed); (4) write `policy-state.json` with the new `version` (as `network.ts:541`); (5) delete the op files named in `P.reads`; (6) remove the stale base names. A crash after (1) leaves `highestSeen` at 57 and the base at 56: a previously signed v57' on base 56 is refused `rollback` (`policy.ts:469-471`), no fork. A crash after (2) leaves P in force and its `reads` already drop its ops (the loader derives it, 2.5); steps 3 to 6 are cleanup the next writer repeats.

**Write order, op admission (inside the lock):** (1) if this is the first retained op and a base exists, rewrite it under the third name and remove the old names (2.8); (2) write the op file; (3) write the state; release the lock; (4) acknowledge the relay. A crash before (2) leaves the op unacknowledged in the inbox (retried); after (2) the unlisted-valid rule adopts it.

The inbox `handled ids` (FIFO, 2048, `carriers.md:19`) only avoid re-work; the op store's ids decide.

### 2.8 Schema marker and file names

An older build that ignores retained restrictions would enforce the base layer and fail OPEN. Precedent: the deny list (`policyMode.ts:19-22`, `network.ts:535-541`). `installPolicy` today picks `policy-deny.json` when blocks exist and `policy.json` otherwise and `removeStalePolicyFile` knows two names (`network.ts:538-540,547-554`). New rule: while ANY op is retained (after step 5 of P), the base is written under a THIRD name (proposal `policy-ops.json`) and both other names are removed (`removeStalePolicyFile` loops over the other two); the loader reads all three, the higher version wins (`network.ts:603-609`), and a file under the third name whose version differs from `policy-state.json` is `store-damaged` (a new load check: today none, option doc section 2). A build that does not know the name finds no policy and refuses everything. When the store is empty the base returns to the old names. `policyFiles` and `existingPolicyFiles` (`policyMode.ts:25-36`) gain the third name and the store directory. `policy-ops-state.json` carries `schema: 1`; a higher schema refuses to load.

### 2.9 Mode switch and key rotation

The op store belongs to the ADMIN line (`policyFiles` has its own names per mode, `policyMode.ts:25-29`); local mode takes no ops (`wrong-mode`). A mode change from admin to local archives the line like the policy files (decision 68: "archived the same way", never deleted), including state, `policy-ops/`, reset token and the third base name; back to admin the list is empty until the admin signs one; the delegate confirmation says "N retained restrictions are archived with the admin policy". A mode switch by a build that does not know the third name (INFO) archives only the two names it knows and leaves the third file and the store behind: the old build is already refusing everything (no policy under the names it reads), and when the machine is updated the new loader finds a third-name base whose version differs from `policy-state.json` (2.8) and says `store-damaged` with the fix; it cannot be prevented, only detected. Admin key rotation (decision 26, not built, `_index.md:186`): until it is designed, retained ops signed by the old key fail verification and the machine stops, loudly; the procedure must first sign a whole policy that reads every retained op (old key), which empties the store, then change the pin. Open.

### 2.10 Admission with no base (review 5 INFO)

A target with no policy yet admits ops: the store and state are created, the base layer is empty, nothing is allowed (every command is refused anyway), and no marker file is needed because there is no base for an old build to read. The first whole policy (built on version 0 or from a read) reads them as usual. Capability for such a target is recorded only after it answered a read or admitted an op, so a never-contacted target is not sent ops (section 7).

## 3. Status lifecycle

### 3.1 States of a restriction (page and `machine requests`)

| State | Source | Text (proposed) |
|---|---|---|
| `signed` | in the admin outbox, not sent | "Signed, not sent: mac-m2 is not known to support increments (section 7)" |
| `sent` | direct ack, or inbox store | "Sent to mac-m2 (direct / queued at the relay)" |
| `waiting` | sent, no read yet; or `deferred` with its reason | "Waiting for mac-m2 (offline since 14:02). Applied when it comes online, until 2026-12-30" / "Held by mac-m2: store-full. Sign a whole policy that reads its retained restrictions" |
| `applied` | status read: admitted | "Removed on mac-m2 as of 14:30" / "Blocked on mac-m2 as of 14:30" |
| `applied` + note | status read | `still allowed by <entry>`; "no effect now: pc-q has no own list"; "alias changed since signing: both forms are blocked"; "also removed for pc-wfollonier (own list)" |
| `applied late` | admitted after a whole policy newer than the op, or adopted from an unlisted file | "Applied 3 days late: it overrides policy version 58 (yoga6, signed after this restriction, which that policy had not read). Check that this is what you want" (signer on the next read; page notice) |
| `overridden` | a whole policy named it in `reads` | "Lifted by policy version 57 (yoga6, 14:40)" |
| `refused` | admission log | reason and fix (2.6) |
| `lost` | the next read fails `unknown-message`/`unknown-kind` | "mac-m2 no longer supports increments (older build?): update it and sign the restriction again" |
| `expired` | admin clock past `notAfter`, nothing admitted or refused | "Not applied before 2026-12-30 (last reason: store-full). Sign it again" |

Nothing is called "removed" or "blocked" before `applied`. Words align with `allow-flow-ux.md` ("Waiting -> Signed -> Delivered -> Installed").

### 3.2 Reads

Documents reach an offline machine only through the relay inbox and the daemon dials no one for documents (`carriers.md:19`): no push; `waiting` resolves when an admin machine can open a session (page poll, `machine requests`).

- **`op-status` (unsigned, cheap):** op ids in, per id `admitted | lifted | adopted | refused:<reason> | deferred:<reason> | unknown`, plus the target `now`, `opsLevel`, `retainedCount`. Ids are random 128-bit, so knowing one is the capability; no command or entry in the answer. Family of `requests-peek` (decision 178). **DISPLAY ONLY:** never grants a right, never feeds `reads`; the UI labels it "reported by mac-m2, not verified".
- **`policy-read` (admin-signed, paged):** the fetch of `policy-read-from-target.md` section 1, extended to return the signed base and the retained signed ops read from disk (not only the state), `store-damaged` and `resetToken`. The only source of `reads`. Paged by cursor (the frame cap is from that document, not re-read in code).

## 4. Clocks

No clock orders anything after admission (2.2), so skew cannot make a restriction lose. Clocks matter for the window: `issuedAt` more than 120 s ahead of the target is `not-yet-valid`, `deferred` (`clockSkew.ts:10`, `policy.ts:452-457`); `now > notAfter` is `expired` (`policy.ts:459-461`). Warnings above 30 s with both clocks and the fix reuse `clockSkewProblem` (`clockSkew.ts:13,37,43,47`), fed by the target `now` in `op-status`. A sleeping restriction can be admitted up to its `notAfter`: the 3-day default limits "applied late". Text: `mac-m2 did not apply the restriction (not-yet-valid): dated 14:40:12, mac-m2's clock reads 14:31:05. Fix the time sync of either machine (Linux: ..., Windows: ...); the op stays queued.`

## 5. Hard rules 3 and 4

Text (`threat-model.md:380-381`). Rule 3: "A peer request is executed only if it matches an allowlist entry for that peer, within its limits, after expansion of the aliases signed in the same policy body (decision 183: whole-token `<@name>` only, one pass; the caller never supplies expansion text): byte for byte for an exact entry, or, for a typed entry signed under rule 4 (decision 79, amendment to confirm by the user), with every fixed word equal and every value accepted by the whitelist of its type; no wildcard, no regex, no free command on the wire." Rule 4, first sentence: "A change that widens rights (policy, registrations, pair secrets) is applied only with a valid signature whose base version equals the current one (compare-and-set, decision 27)."

Protects: rule 3, the reviewed text and its alias expansion are one signed unit; rule 4, a widening applies only on the state the signer looked at, and replay or restore cannot widen (T-16, `threat-model.md:118`). Restrictions only narrow, so they need neither a base nor the state the signer saw; their risks are a restriction that fails open (a lost block, a lost update) and a lost restriction (restore).

**Proposed amendment, rule 4**, after the first sentence: "A restriction (removing an allow entry, adding a deny entry) is applied from a signed policy op bound to this target and valid in its window, with no base version; restrictions commute and are idempotent; a retained restriction is dropped only by a signed whole policy that names it with its digest, or by a signed reset; and a machine whose retained restrictions cannot be verified applies no policy." If unblock stays an op (open question 1) add: "an unblock names the blocks it lifts and loses to any block it did not name".

**Proposed amendment, rule 3**, after "same policy body": "; a deny entry signed in an op also carries its reviewed expansion and blocks a request that matches either that expansion or its current expansion, so a changed or removed alias never lifts a block; a removal signed in an op removes every entry whose expansion equals the removed one".

**T-16** (`threat-model.md:118`) weakened in the same step: "compare-and-set applies to whole policies; restrictions are idempotent and cannot widen; accidental loss of a restriction is detected by the id list and the integrity rule; a same-user editor of both files and a restore of both are the residual of T-174".

**New threats (PROPOSED T-ids; last in the register is T-171)**

| Id | Threat | Control |
|---|---|---|
| T-172 | Replay or reorder of ops | commutative and idempotent; covered ids from signed `reads`; window |
| T-173 | A whole policy resurrects a removed or blocked entry (stale, blind, auto-filled `reads`, or a block dropped with a stale expansion) | restriction wins unless named with its digest; client builds `reads` from a verified read only; review lists every lifted restriction; extra deny entry for a differing expansion |
| T-174 | Restored target loses ops; same-user editor deletes or re-plants one | id list and sha256 catch accidents; NOT a same-user editor (residual, as `highestSeen`); re-planted files adopted loudly |
| T-175 | An alias change or removal lifts a block, or a removal misses an alias-form entry | `expanded` text matched both ways (2.2, 2.4) |
| T-176 | Op signature used as a policy or the reverse | separate domain, cross-verification tests both ways (decision 68, `_index.md:89`) |
| T-177 | Downgrade or old-build mode switch ignores retained restrictions | third file name, schema marker, version cross-check, warning on path (c) (2.8, 2.9, 6) |
| T-178 | Lost update or double lock holder on the policy line | lock primitive of 2.7, write order with `highestSeen` first, unlisted-valid-op rule |
| T-179 | Flood, oversized store, deny cap | per-batch cap, soft and hard caps, deny within 50, `covered` cap; admin key needed to sign anything |
| T-180 | `op-status` misleading; clock rollback re-admits a dropped op; a sleeping op overrides a later re-allow | display only; narrowing only; `applied late` notice, 3-day default window |

## 6. Whole policy, fetch, and the path for sleeping or old targets (b, c)

Packages 1 and 2 of `policy-read-from-target.md` (cache and pending of decision 201 stay as built; fetch, `verifyFetchedBase`, one unlock). Additions:

- The fetch returns the retained ops; the admin folds them and fills `reads` (2.3, only from that answer). A target with no retained op needs no `reads` and no body version 6.
- A whole policy with `baseVersion` ABOVE the target's version WAITS (`documentApply.ts:176-186`, `inboxLoop.ts:305-312`); one with a LOWER base is refused `stale-base` and deleted.
- (c) Target asleep: offer "wake it now and read its policy" when the MAC is known (`machine wake`, decisions 62, 75, 97, option doc). If unreachable, or too old for `policy-read` (`peer-too-old`), send a whole policy through the inbox built on the LAST VERIFIED copy, with the warning ("built on version N read at T; mac-m2 refuses it with its version if it changed") and the choice [wake / send on the last verified copy / cancel], not a hidden flag. Compare-and-set keeps it safe (`policy.ts:462`).
- **Downgraded target holding retained restrictions:** it refuses everything until a whole policy is installed (2.8), and an older build installs it under `policy.json`, where nothing enforces the retained ops. The admin folds every restriction it knows about (from the last read, else from its own outbox) INTO the policy (entries removed, blocks added, both expansions) and the warning NAMES them: "mac-m2 held 3 restrictions (remove X, remove Y, block Z) that an older build cannot enforce; this policy includes them". If it knows none, it says so.
- A restriction toward an old-build target uses this path (a whole policy that omits the entry); a stale copy gets `stale-base` naming the version but not the content (`policy.ts:466`): only updating that machine fully fixes it.

## 7. Migration and capability

| Area | Plan |
|---|---|
| Versions | Whole policies keep `version`/`baseVersion`; ops do not change them; `machine allowed` shows "version V + N restrictions" |
| Capability | Positive only, a LEVEL: recorded after the target answered `op-status` or `policy-read`, or admitted an op. Unknown = not capable. Never inferred from the absence of an error: an older build answers `unverified` to an unknown kind (`directDelivery.ts:61`), a newer one `unknown-kind` -> `peer-too-old` (`document.ts:391`, `directDelivery.ts:133-134`) |
| Target not known capable | No op through the inbox (an old build deletes it). A direct attempt may probe -> whole-policy path (6) |
| Downgraded after being recorded capable | An op sent in between is lost silently until the next read, which fails -> `lost` (3.1). Offline machines give no signal: residual |
| Self target | Applied locally through the same applier and lock, status immediate (as `policyWeb.ts:230`) |
| Local-mode target | Refused `wrong-mode` (`policy.ts:437-438`) and refused before the passphrase on the peer-modes record |
| Spec to change in the same step | Hard rules 3, 4; T-16; decisions 27, 54, 68, 201 (`_index.md:42,75,89,210`); `policy-read-from-target.md` section 7 question 2 and section 1; `command-aliases.md` section 6; `deny-list.md`; `app-module-parity` row 19 |

## 8. Scenarios

**1. Asleep target.** mac-m2 (recorded capable) asleep. User removes `systemctl restart nginx`: one passphrase, no read. Op `signed` -> `sent` (inbox) -> `waiting (asleep since 12:10)`. It wakes; the inbox loop admits it under the lock; the entry no longer matches. Next read: `Removed on mac-m2 as of 14:30`. Past `notAfter`: `expired`, "Sign it again".

**2. Old-build target.** The user blocks `rm -rf`. The direct attempt answers `unknown-kind` (`directDelivery.ts:133-134`) or `unverified` (`:61`); mac-m2 is offline and not known capable: nothing is sent. The admin says: "mac-m2 is not known to support increments. (1) Update it (`machine cli update` on mac-m2); this restriction stays signed here until 2026-12-30. (2) Send a whole policy with the block, built on your last verified copy (version 12, read 3 days ago); mac-m2 refuses it with its version if it changed. [1/2/cancel]". Nothing is queued as an op.

**3. Two admin machines.** yoga6 removes X, thinkcentre blocks Y, neither reading the other. Both ops are admitted in any order and apply. Each admin sees its own `applied` and the other's op on the next read. A concurrent `unblock Y` (a+) loses to the block: `not lifted: blocked by thinkcentre at 14:31; read the list and unblock again`.

**4. Replay.** The same op twice: `already applied`. An op named in a later policy's `reads` arrives again: ignored, `lifted`. Past `notAfter`: `refused: expired`.

**5. Restored target.** The backup predates `remove X`. If state and files were restored together, the restriction is gone (T-174 residual) until the admin reads (X shows allowed) and signs it again. If the state lists ops whose files are missing: every command refused naming them; recovery by a whole policy with `reads`, or `resets` when nothing can be listed.

**6. Whole policy signed after a remove, two removers.** yoga6 signs r1 and thinkcentre r2, both `remove X`, both retained. The admin reads `[r1, r2]` and builds v57 re-allowing X with `reads [r1]` only: r1 dropped, r2 stays on top, X NOT allowed, status "X not in force: removed by thinkcentre (r2), not read by this policy"; the admin reads again and signs with both. A policy built before r1 arrived (`reads []`) that contains X applies for its other entries; X stays removed. A re-allow after seeing both names both with digests: X allowed, both `lifted by policy v58`.

**7. Own list.** `remove defaults X` (scope all) retained. A whole policy later gives Q an own list seeded from a stale copy containing X: the retained remove still applies to Q's list; Q cannot run X. Opposite case: `remove peers.Q X` when Q has no own list: admitted, status "no effect now: pc-q has no own list, X is allowed for it by the defaults".

**8. Block with an alias, alias changed, then dropped.** `put deny <@flow> worker`, `expanded` `node /opt/flow.js worker`; `flow` later changes (signed whole policy, approval lists the deny use). Both forms stay blocked while the op is retained. The admin reads and signs a policy naming the op: because `expanded` differs from the current expansion, the builder adds a second deny entry with the old text; the review says "block keeps both expansions".

**9. Retained op unverifiable (45 days later).** Only the inner signed op is stored and re-checked (signature, key id), so a 30-day-old envelope does not matter (`document.ts:195,412`). If a file is damaged or the key changed: every command refused, ids listed; recovery by `reads`, or `resets` if the state itself is corrupt. A `resets` policy that waits for its predecessor keeps the token; it is consumed only when the policy applies.

**10. Caps.** 64 retained removes: `[warn]`. 256: the next is `deferred: store-full` (kept in the inbox, `op-status` says so; at `notAfter` the row turns `expired` with the reason). Deny: base 40 blocks plus 10 retained puts is the limit; the 11th is `deferred: deny-list-full`. A blind whole policy with 45 blocks while 8 retained puts exist is refused `deny-list-full` naming them.

**11. Concurrent writers.** The daemon admits r2 while `machine admin allow` installs a whole policy on the same machine: the second writer waits for the lock (a dead-holder takeover is single-winner). Either order leaves r2 effective or covered by that policy's `reads`; a loader that reads state and files while a writer deletes an op file retries and sees consistent data.

**12. Late restriction and re-planted file.** r1 (signed Monday) reaches a machine that slept until Thursday; yoga6 had re-allowed X in v58 on Wednesday after a read that never saw r1. r1 applies on top of v58: X removed; both admins see `applied late: overrides policy version 58`. A copied archive file put back in `policy-ops/` is adopted with an `adopted-unlisted` log entry and the same notice.

**13. Crash during a whole policy.** Power loss after `highestSeen` 57 is written and before the base: version 56 stays in force, a document signed on base 56 for version 57 is refused `rollback` (`policy.ts:469-471`); P is sent again (the relay copy was not acknowledged).

## 9. Rejected (moved out of v0.3, kept for the record)

| Item | Why |
|---|---|
| Allow increments (puts that widen) | User decision: allows stay whole policies with fetch |
| Clock last-writer-wins for allows, `(at, id)` tie rules | Same; clocks decide nothing in the kept design |
| Causal `saw` for allows, `supersedes` closure | Needed only to order concurrent widenings. Kept ONLY as `reads` (whole policy) and `saw` of `unblock` |
| Checkpoint op with `covers` | Compaction was its only job; replaced by "a whole policy that names retained restrictions with their digest drops them" |
| Strictness of limits among concurrent puts; own-list marker, generation keys, renew ops | No widening puts |
| Alias hash binding for allow entries | Allows are whole policies; for deny, `expanded` text instead |
| Per-key dedup of retained ops (v0.4) | Lost a restriction when `reads` named only one of two |
| Tombstone retention of 90 days | A time drop is a widening; retained restrictions end only by `reads` or `resets` |
| Target-signed reports | No push path exists (`carriers.md:19`); `op-status` is display only |
| "The CLI goes through the daemon" for the writer rule | False (callers of `installPolicy`, 2.7); a lock replaces it |
| The existing `withFileLock` as is | Takeover race and live-holder steal (`fsutil.ts:98-108`), 2.7 |
| Time-expiring reset token | Would die while a policy waits for its predecessor |
| Deferring or re-opening the hybrid | Decided by the user; not on the table |

## 10. Costs and open decisions

### 10.1 Work packages (TDD, machine-core first, P-7)

| # | Package |
|---|---|
| 1 | Core: op body, sign/verify, strict parser, pure `foldRestrictions` (equivalence, own lists, scope, no-own-list effect, deny `expanded`), `reads` (`{id, sha256, notAfter}`) and `resets` in the policy body (v6), `applyPolicy` handling incl. `deny-list-full`, `covered-full`, `reads-mismatch`; property tests (any order and duplicate give one state) |
| 2 | Lock primitive: `policy-store` lock with owner token, guarded dead-holder takeover, no age steal, sync and async variants; deterministic interleaving tests; migrate the revocation `seen` user |
| 3 | Target store: `policy-ops/`, state, loader (retry on mismatch, integrity, unlisted-valid adoption with log), third file name, `removeStalePolicyFile` loop, `policyFiles`/`existingPolicyFiles`, version cross-check, `installPolicy` under the lock with `highestSeen` first, mode-switch archive, reset token |
| 4 | Admission and delivery: kind in `DOCUMENT_KINDS` and the applier; typed `deferred` reasons through `documentApply.ts` and `inboxLoop.ts`; caps; `deferred` map for `op-status`; verification cache; loader cost measurement (user-approved single run) |
| 5 | Frames: `op-status`; `policy-read` returns retained ops from disk, `store-damaged`, `resetToken` (inside package 2 of the fetch design) |
| 6 | Admin: outbox, capability level, `admin allow --remove`/`block` emit ops, `buildReads` from a verified answer only, second deny entry for a differing expansion, review diff against the folded state, path (c) choice and downgrade warning, states on page and CLI, browser twin and extension summary (`browser-signer-extension.md` not read), spec rows |

The hybrid as decided = these 6 packages for (a) plus the 5 of the fetch design for (b) and (c) (WP2-WP6 of `policy-read-from-target.md`): 11. Order of work: package 2 (lock) and package 1 (core) first; they unblock the rest.

### 10.2 Open questions (one per line, recommendation after the dash)

1. Unblock widens (T-80, hard rule 4): op or whole policy? - whole policy: it removes `saw` and a second rule-4 clause.
2. Body version 6 for `reads`/`resets`: accept this document change? - yes (the alternative refuses whole policies while restrictions are retained, which blocks re-allowing).
3. Default caps (soft 64, hard 256, deny within 50, `covered` 4096) until the loader measurement: accept? - yes.
4. A restriction to a target not known capable goes as a whole policy on the last verified copy (choice in the refusal): accept? - yes.
5. `remove` on defaults applies to own lists too (`scope: all` default), changing today's "untouched and named": accept? - yes, it only narrows and is shown at signing.
6. Approve one measurement run of 256 signature verifications on this machine (for the final caps)? - yes, single run.
7. Admin key rotation must first empty the store with a whole policy: accept until rotation is designed? - yes.

## 11. Review answers

### Review 5 (v0.5 to v0.6)

| # | Finding | Answer |
|---|---|---|
| HIGH1 | Write order must keep `highestSeen` first | Confirmed (`network.ts:531-541`, comment "highestSeen first"). Fixed (2.7): order (1) `highestSeen`, (2) base, (3) ops state, (4) `version`, (5) delete op files, (6) stale names; crash analysis and scenario 13 |
| HIGH2 | Stale-lock takeover race; live holder stolen after 30 s | Confirmed (`fsutil.ts:98-108`: both waiters `removeQuietly`; mtime written once at creation; stale = age OR dead pid). Fixed (2.7, package 2): primitive requirements (no age steal, guarded single-winner takeover with owner token, async variant, deterministic tests). Whether pid reuse or a crashed guard needs more is the stated residual |
| HIGH3 | Dropping a deny op via `reads` loses `expanded` | Partly disputed: for a deny kept by a policy the alias edit is a signed whole policy whose approval lists the deny uses and flags widening (`command-aliases.md:79,90`) and removing a used alias is refused (`:92`), so a later alias change is not silent. Confirmed for the case where `expanded` already differs from the current expansion: fixed (2.3): the builder adds a second deny entry. `readEntryText`'s alias check not read (`policy.ts:254` only) |
| MED4 | Re-planted valid op file overrides a re-allow with no trace | Fixed (2.5, 3.1, scenario 12): `adopted-unlisted` admission entry, audit line, `applied late` |
| MED5 | Loaders do not lock; transient total refusal | Fixed (2.5): retry up to 3 times; files deleted only after the state stops listing them |
| MED6 | `resets` under-specified | Fixed (2.3, 2.6): no time expiry, single-use, consumed on apply, newest token only, waiting-predecessor in the table; "hidden file" residual stated |
| MED7 | `remove` on `peers.Q` with no own list | Confirmed (`policy.ts:580-583`). Fixed (2.2.4, scenario 7): admitted, status "no effect now", refused at signing when the last read shows no own list |
| MED8 | Deferred reasons do not exist in code | Confirmed (`inboxLoop.ts:299` hardcodes `not-yet-valid`; `documentApply.ts:159,173` map only it; `:193` `error`). Fixed (2.6): typed reason in the `deferred` result, `DeferredError`, `keep()` with the reason, `deferred` map, expiry text, tests; package 4 |
| MED9 | Blind policy with 50 blocks plus retained puts breaks the cap | Confirmed (`policy.ts:75,240-242`). Fixed (2.3): policy refused `deny-list-full`, naming the blocks; loader treats an over-cap fold as `store-damaged` |
| MED10 | Up to 1024 signature checks per `loadNetwork` | Confirmed (`documentApply.ts:138`). Fixed (2.5): lower default caps (64/256), verification cache, one user-approved measurement (question 6); load cost remains unmeasured |
| MED11 | Integrity rule is cosmetic against a same-user editor | Accepted (2.5, 5, T-174): stated as accident detection only, same residual as `highestSeen` (`policy.ts:402-404`) |
| INFO1 | Lock is synchronous (`sleep(20)`, up to 5 s) | Fixed (2.7 point 4): async variant in the daemon, `store-busy` deferral on timeout |
| INFO2 | Mode switch by an old build does not know the third name | Described and detected (2.9, 2.8 version cross-check); cannot be prevented |
| INFO3 | Admission with no base | Defined (2.10) |
| INFO4 | `covered` at its cap | Defined (2.5): `covered-full` refuses a policy with `reads`, naming the date |
| Coordinator | Drop "build fetch first / keep as candidate / defer" wording; hybrid not reopened | Done: status line, 10.1 order of work, assessment section removed, "Deferring" listed under Rejected |

### Earlier reviews

Reviews 1 to 4 (v0.2 to v0.5): allow-side designs are in section 9; restriction-relevant answers (inner signed op and 30-day envelope, `expanded`, reasons table, schema marker, lock, no dedup, equivalence, own lists, `reads` digests, `resets`, deny cap, mode switch) are folded into 2.1 to 2.10.

## Not verified

No code or tests run. Read this pass: `network.ts` 485-560, 575-612 and `readJsonObject` 66-78; `fsutil.ts` 77-135 (`withFileLock`); `documentApply.ts` 130-200; `inboxLoop.ts` 236-320; `policyMode.ts` 15-42; `policy.ts` 236-262, 355-660; `document.ts` 24-38, 190-198, 400-445; `directDelivery.ts` 56-64, 126-136; `carriers.md` rows and lines 15-30, 60-72; `clockSkew.ts`; `command-aliases.md`. Not verified: `readEntryText` (the alias check of a deny entry), `holderIsAlive` and `removeQuietly` bodies, whether pid reuse breaks the takeover rule, whether the daemon and the CLI contend on the same files in practice, how an older build behaves with no policy file beyond `network.ts:603-609` and `policyMode.ts:19-22`, relay behavior for an unknown kind, whether `hello` carries the build, load cost of 256 signatures, the frame cap and paging (from `policy-read-from-target.md`), webcrypto twin, `browser-signer-extension.md`, the exact review-5 text (known only through the coordinator's summary), `policyEdit.ts` `peersWithOwnList` beyond its field comment.
