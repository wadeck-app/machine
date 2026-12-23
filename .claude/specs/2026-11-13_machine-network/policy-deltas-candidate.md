# Policy restrictions as signed increments (hybrid): design

**Status:** candidate v0.8, 2026-12-23. Spec only, nothing built. User DECISION (final, not to be reopened): HYBRID. Restrictions are isolated signed ops with no read before signing; allows and every widening are whole policies with fetch-before-sign. The ops are built, correctly.
**Changelog:** v0.8 after review 7. `policy-state.json` stays as a monotonic MIRROR of `highestSeen` (written before the store, never archived, the rollback floor for old builds and mode switches); `resets` has a defined `baseVersion`; unblock is NOT an op (whole policy, stated as the rule); `reads` is a list of ids plus one aggregate digest, partial reads allowed, unretained ids refused; a retained block is folded as alias-free entries and the fold is asserted BEFORE commit; lock: token check before and after the rename, acknowledge only after read-back, bounded retry set for Windows errors; store/old-name tie rule; covered kept across a reset. v0.7 after review 6. ONE store file (`policy-store.json`) holds base, version, highestSeen, retained ops, covered ids and logs, replaced by ONE atomic rename: this removes the multi-step write order, the version cross-check, the separate op files, the file-delete failures and the loader retry. Lock: atomic creation, empty lock never taken over, age bound for a reused pid, sync only (short wait in the daemon). `resets` bound to the damaged file digest and refused when the store is healthy. Deny cap counted by expansion. Remove on `peers.Q` lost to a dropped own list: listed. v0.6: lock requirements, typed `deferred`, `reads` extra deny entry. v0.5: no dedup, equivalence, `reads` digests. v0.4: scope cut to restrictions.
**Citations:** `file:line` = read in this pass. "(option doc)" = `policy-deltas-option.md`. "(inference)" = not verified in code.
**Terms:** **op** = one signed restriction batch for one target. **Retained** = kept by the target until a whole policy reads it. **Fold** = effective lists from the base layer and the retained ops. **Store mode** = the target holds `policy-store.json` (entered by the first admitted op).

## 1. Summary

| Kind of change | Mechanism |
|---|---|
| (a) Restrictions: remove an allow entry, block (deny entry added) | Signed op. No read before signing, no base version. Commutes. Goes through the inbox to a sleeping target that is known to support ops |
| (a+) Unblock (deny entry removed) | NOT an op: it widens, so it is a whole policy with fetch (rule, review 7 MED9; the user listed it under (a), this is the one deviation, recommendation of this design) |
| (b) Allows and every widening, aliases, own lists, renewals | Whole policy, fetch-before-sign (`policy-read-from-target.md` packages 1 and 2): no flag, "this machine holds no copy of X's policy: building on version 0" (decision 201b, `_index.md:210`) |
| (c) Target asleep or too old for (b) | Wake first (known MAC); else inbox on the last verified copy with an explicit warning and a choice to proceed (answers open question 2 of `policy-read-from-target.md`, which recommended refusing; update that file, not done here) |

The user sees: removing or blocking never fails with "stale base" and works while the target sleeps; every other change is built on what the target really holds.

Caveat: ops reach a sleeping target only if its build knows them. An older build DELETES an unknown kind from the relay (`inboxLoop.ts:241-243,295-296`; `refuse()` acknowledges, `:247-253`). For a target not known capable a restriction goes as a whole policy (path (c)), not as an op (section 7).

## 2. Model

### 2.1 The op

New document kind `policy-op` (`DOCUMENT_KINDS`, `document.ts:27`; browser twin `machine-webcrypto/src/documents.ts`), new domain `machine/policy-op/v1`. The op is the sealed payload of an envelope, like a policy, with its OWN signature (inner signed op, at most 16 KiB).

| Field | Meaning |
|---|---|
| `v`, `level`, `id` | format 1; op level needed (section 7); random 128-bit id |
| `target`, `adminKeyId`, `signer` | target uuid (`policy.ts:448-450`); pinned key id (`policy.ts:437`); signing machine (display only; one admin key everywhere, decision 177, `_index.md:186`) |
| `issuedAt`, `notBefore`, `notAfter` | admission window, default 3 days, at most 30 days (`document.ts:195`; the policy default is 7 days, `policyEdit.ts:32`); admission only, never re-checked at load |
| `items` | at most 32: `{ list, shell, text, action, expanded, scope? }` |

`list` = `defaults`, `peers.<uuid>` or `deny`. `action` = `remove` (allow lists) or `put` (deny only = block). There is no `unblock` and no `saw`: lifting a block is a whole policy, so no op needs causal context. `text` as signed (alias form kept). `expanded` = the one-pass expansion of `text` at signing, a plain line without `<@`, required on both actions (2.4). `scope` (`remove` on `defaults` only) = `all` (default) or `list`.

**Digest of a signed op:** sha256 over the canonical JSON serialization of the whole signed object `{body, signature}`, produced by the same canonicalizer as the signature (the function behind `signDocument`, `policy.ts:392`, to be named at implementation; not read). The digest never depends on file formatting, because ops are stored as objects inside the store file (2.5).

### 2.2 Fold

Effective state = base layer (the last whole policy; empty when none, 2.10) with retained restrictions applied:

1. Restrictions commute and are idempotent: any arrival order, any duplicate, same state. No clock decides anything after admission.
2. **Equivalence:** a `remove` removes every entry of the affected lists whose text equals the item `text` OR whose expansion (current aliases, `entryExpansion`, `policy.ts:595`) equals the item `expanded`, same shell. A command still allowed by a non-equivalent entry (a typed entry that matches it) is reported `still allowed by <entry>`, never "removed".
3. **Own lists:** an effective list is the peer's own list when it has one, else the defaults (`policy.ts:580-583`). A `remove` on `defaults` with `scope: all` applies to the defaults AND to every own list holding an equivalent entry, including an own list a later whole policy creates or seeds from a stale copy, unless that policy reads the op. `scope: list` applies only to the defaults. Today `admin allow --remove` leaves own lists untouched and names them (decision 54); the signing review lists the peers whose own list holds the entry in the last read.
4. **`remove` on `peers.<uuid>`:** applies to that peer's own list only. With no own list the effective list is the defaults (`policy.ts:580-583`), so X stays allowed for that peer; the op is admitted and retained, and the status says "no effect now: pc-q has no own list, X is allowed for it by the defaults of mac-m2; remove it from the defaults (scope all) or give pc-q an own list". The signing step refuses the same case when the last read shows no own list. **If a later whole policy drops Q's own list (review 6 MED8)**, Q falls back to the defaults and a retained `remove peers.Q:X` has no effect; the review of that policy lists it ("dropping pc-q's own list lifts: remove peers.pc-q:X, which the defaults still allow") and the status of the op becomes `no effect now`.
5. A `put` deny is a block for every list. A `remove` of a key absent from the base is kept (a later blind whole policy could add it).
6. Unblock is not an op: a block leaves only through a whole policy that reads it (2.3). A retained block therefore cannot be raced by a concurrent unblock.
7. NO per-key dedup: every distinct op is retained under its own id. Two removes of X by two admins are two ops; X is removed while either remains.
8. **Deny identity (review 6 MED12):** two blocks are the same block when they have the same shell and the same expansion (`expanded` of an op item; the current expansion of a base entry, plain string comparison of the line or of the typed template after expansion). Counting, the 50-cap (`policy.ts:75`) and the fold all use this identity, so duplicates count once.

### 2.3 Whole policy against retained restrictions (`reads`, `resets`)

A whole policy built from a fetch (`policy-read-from-target.md` section 2) carries `reads: { ids: [id...], digest }`: the ids of the retained ops it folded and ONE aggregate `digest` = sha256 over the sorted `id:opDigest` pairs, each `opDigest` being the digest of 2.1 as the answer returned it (review 7 HIGH3). An id is about 26 bytes, so 256 ids are about 7 KiB, where per-op entries with a digest and a date (about 150 bytes) would reach 38 KiB and not fit beside a normal policy in a sealed document (`MAX_DOCUMENT_BYTES` 64 KiB, `document.ts:30`; roughly 48 KiB of clear text, inference). `checkPolicySize` (`policyBudget.ts:61`) must count the `reads` bytes. **Reads may be partial**: a policy names as many ids as fit, the others stay retained on top; a full store is drained by successive policies, never wedged. New body fields: body version 6 exists only for `reads` and `resets` (lowest-version rule, `policy.ts:357-367`; an older build refuses an unknown field, fail closed). On applying P (after the usual checks, `policy.ts:419-473`):

- every named id must be retained or already `covered`; any other id is refused (`reads-unknown`): there is no legitimate producer of a read of an op the target never held, because `buildReads` takes ids only from a `policy-read` answer; the aggregate digest is recomputed from the retained ops, and a mismatch refuses P (`reads-mismatch`, "read again");
- named retained ops are dropped. Their ids become `covered` with `until = op.notAfter + 30 s`: the inner window is checked as `now > notAfter` with no skew (`policy.ts:459`), the 30 s is the envelope skew (`DOCUMENT_SKEW_SECONDS`, `document.ts:38`, used at `document.ts:411-412`), and a late arrival of a covered op is ignored;
- ops not named stay on top of P: the restriction wins, and P's status says "N entries are not in force: removed by yoga6 at 14:31, which this policy had not read";
- **deny cap:** if the distinct blocks of `P.deny` plus the distinct retained blocks P does not read exceed `MAX_DENY_ENTRIES` (50, `policy.ts:75`), P is REFUSED `deny-list-full`, naming the blocks: "read the list (`machine admin policy refresh mac-m2`); keep within 50";
- the review (CLI and page) diffs P against the FOLDED read state and lists every restriction and block it lifts, and every retained restriction it makes moot (a dropped own list), as widenings.

**A block dropped by `reads` keeps its reviewed expansion.** Today an alias edit is a signed whole policy whose approval view lists deny uses and flags widening (`command-aliases.md:79,90`), and removing a used alias is refused (`:92`), so a deny kept by a policy is protected. The new case is an op whose `expanded` already differs from the current expansion: the client (`buildReads`) adds a SECOND deny entry (the `expanded` text, no alias, counted by 2.2.8) and the review says "block Y: keeps both expansions". The alias check of a deny entry is `assertDeny` -> `readEntryText(..., aliases)` (`policy.ts:254`; `readEntryText` itself not read).

**Attestation:** the target cannot prove the admin client read anything. One function in machine-core builds `reads` only from a verified `policy-read` answer (never from the outbox or `op-status`), and `baseVersion` must equal that answer's base version. Not enforceable against a modified client that holds the admin key.

**Signed reset (review 6 HIGH5, review 7 HIGH4):** when the store file cannot be used (unparseable, or the base fails verification), `policy-read` answers `store-damaged` with a `resetToken` bound to the sha256 of the damaged file bytes at that moment, and with the floor read from the mirror `policy-state.json` (2.5): `resetBase = max(mirror.version, mirror.highestSeen)`. The target stores `{token, fileDigest, resetBase}` in `policy-store.reset.json` (written under the lock). A damaged store reveals neither its version nor its `highestSeen`, so the reset policy's compare-and-set is NOT against the store: P must carry `baseVersion = resetBase` (and therefore `version = resetBase + 1`, `policy.ts:371`, strictly above the mirror's `highestSeen`, so the rollback guard `policy.ts:469-471` holds); the target checks `P.baseVersion == resetBase` instead of `state.version` and then the usual rollback test against the mirror. A once-valid document built on an older base can never pass. A whole policy may carry `resets: <token>`. At apply the target recomputes: if the store VERIFIES CLEAN now, P is refused `reset-not-needed`; if the file digest differs from the token's, `reset-stale` (read again); only a still-damaged file with the same digest is reset. No time expiry (a policy waiting for its predecessor, `inboxLoop.ts:305-312`, must keep it), single-use, consumed only when its policy applies. Reset moves the damaged file aside (`policy-store.archived-<time>.json`, never deleted: decision 68 convention, `_index.md:89`), applies P, starts a fresh store whose `highestSeen` is the mirror's and whose `covered` list is copied from the archived file when it parses (review 7 MED8; when it does not, a relay copy of a dropped op still inside its window can be re-admitted: narrowing only, it can override a deliberate re-allow, stated in T-173). The review says "this drops every retained restriction of mac-m2 without reading them". An op that merely fails verification inside a parseable file is NOT a reset case: `policy-read` lists it with id and digest and `reads` drops it (review 6 MED11). Residual: whoever corrupts the file hides its content from any list (same-user-editor residual of 2.5).

### 2.4 Deny and remove carry their expanded text

An entry whose alias cannot be expanded never matches (`matchesLine`, `policy.ts:617-625`); for a deny that is fail OPEN, and a hash cannot be expanded back (`matchDeny`, `policy.ts:642-654`). A deny item carries `text` and `expanded`; a request is blocked if the entry matches with the current aliases OR a pseudo-entry built from `expanded` and an empty alias table matches (same matcher). `expanded` is validated at admission (printable, at most 2048 characters, no `<@`, `MAX_COMMAND` `policy.ts:151`).

**The fold never needs an alias to exist (review 7 MED6).** A retained block enters the folded body as ALIAS-FREE deny entries: one with the reviewed `expanded` text and, when its `text` still resolves to a different expansion, a second with that current expansion. `assertPolicyBody` on the folded body therefore never calls the alias check for an op (the check at `policy.ts:254` and `command-aliases.md:20` sees only base entries), so a legitimate whole policy that removes an alias used by a retained block cannot make the fold unloadable. `command-aliases.md:92` (removal of a used alias refused) guards base entries only; it needs no change for ops. A request that uses a removed alias cannot be expanded and is refused `unknown-alias` as today. **Fold and assert BEFORE commit:** at apply, the target computes `fold(P, retained ops after reads)`, runs `assertPolicyBody` on it, and refuses P `fold-invalid` (with the assertion message) if it throws; an unloadable state is never written.

### 2.5 The store file (review 6 HIGH1, HIGH2, MED7, MED9, MED10, MED11)

`<configDir>/policy-store.json` (admin line only; local mode has none), `writeFileAtomic` (temp file, fsync, rename, `fsutil.ts:9-23`), one file:

```
{ schema: 1, gen: n, version, highestSeen,
  base: SignedPolicy | null,
  ops: [ SignedOp ... ],
  covered: [ {id, until} ... ],
  admissions: [ last 512 {id, outcome, reason, time} ],
  deferred: [ {id, reason, since} ] }
```

Everything that today takes three writes in a fixed order (`network.ts:531-541`: `highestSeen`, then the policy file, then `version`) is ONE write. A crash leaves the old file or the new file, never a mix. Consequences: no state cross-check, no per-op files to delete, no separate state file to disagree, no loader retry, no ordering between `highestSeen` and `version`.

- **The mirror (review 7 HIGH1).** `policy-state.json` stays, as a MONOTONIC MIRROR of `highestSeen` (and `version`), in every layout. Its only writer today is `installPolicy` (`network.ts:531-541`), and `existingPolicyFiles` moves only the two policy files, never the state (`policyMode.ts:33-36`, `policyLocal.ts:283`), so `highestSeen` survives a mode switch today; that stays true. Rules: (1) before any store commit that raises `highestSeen`, write the mirror with the new `highestSeen` (the order of `network.ts:531-534`, "highestSeen first"); (2) after the commit, write the mirror's `version` (repeated at the next load if a crash skipped it); (3) the mirror is NEVER archived, moved or reset (not by a mode switch, not by `resets`, not by `store leave`); (4) in store mode the rollback and base checks of `applyPolicy` use the STORE's `version` and `highestSeen` (so a crash after step (1) does NOT wedge: the store still says 56 and the re-sent v57 applies), and the mirror is only the FLOOR for builds and daemons that do not read the store: an old daemon still running after a CLI upgrade, or a downgraded build, reads the mirror and refuses any document at or below the floor (`policy.ts:469-471`), so a once-valid v57 on base 56 cannot be installed there. The mirror may be ahead of the store after a crash (harmless to this build) and never behind it by more than the commit in flight. This is enough: the single-store-for-everyone option (question 8) is not needed for rollback protection.
- **Layouts.** A target that never admitted an op keeps today's layout unchanged (`policy.json` or `policy-deny.json`, `policy-state.json`). The FIRST admitted op moves it to store mode, and only if the current policy VERIFIES (an old-layout policy that is damaged makes the op `deferred: base-damaged` with the reinstall fix, never a store built on a broken base, review 7 MED7): write the mirror floor, write `policy-store.json` (base = the current policy, `version` and `highestSeen` = the maxima of the old state file, the op, `gen: 1`); only after that remove `policy.json` and `policy-deny.json` (the op is acknowledged to the relay after both). Store mode is sticky: it is left only by a deliberate local command (`machine policy store leave`, proposal: refuses unless no op is retained and the store verifies clean; order: (1) the mirror gets `highestSeen` = the store's, (2) the old layout policy file is written, (3) the mirror gets `version`, (4) the store file is removed; a crash before (4) leaves the store authoritative and the old files are removed at the next load; the mirror is never lowered). An older build finds no policy under the names it reads and refuses everything (the deny-list precedent, `policyMode.ts:19-22`, `network.ts:535-541`; the same "new file written first" order: this build never sees a moment without a policy).
- **Precedence at load:** if `policy-store.json` exists, the base is the HIGHEST-version base among the store's `base` and any old-name file still present (an older build may have installed a newer whole policy in the meantime, 2.9); on a TIE (same version, different content: a fork a stale state could create) the STORE wins, and the old-name file is archived (`*.archived-v<N>`, never deleted) with a loud `[warn]` naming both; `highestSeen` = the maximum of the store's and the mirror's; ops always come from the store. Leftover old-name files with a lower version are removed at load (idempotent; a failed removal is a loud `[warn]`, not a refusal). The admin read view (`policyReadView.ts:31-33`, which cross-checks `policy-state.json` against the policy file) must be adapted to store mode (package 3).
- **Existing wedge (stated, not fixed for the old layout):** in today's order a crash after step 1 (`highestSeen` 57, `version` 56, no new policy) refuses the re-sent v57 as `rollback` (`policy.ts:469-471`, `version <= highestSeen`), and nothing the admin signs repairs it (`policy-read-from-target.md:71`); the recovery section for local recovery in `getting-started.md` does not exist (option doc, finding 9). Store mode removes this wedge for targets in it. Whether ALL installs should move to the store file is open question 8.
- **Re-verified at every load:** the base (signature, pinned key id, target) and every op (signature in domain `machine/policy-op/v1`, `adminKeyId` equals the pinned key, `target` equals this machine). **Integrity rule:** an unparseable file, a base that fails, or an op that fails puts NO policy in force: every command refused, loudly, naming the file and the op ids. The state reader is its own (not `readJsonObject`, which throws without a way out, `network.ts:66-78`). **What this is and is not:** it detects accidents (torn or restored files, a damaged disk) and fails closed. It does NOT detect a same-user editor who rewrites the whole file, exactly as `highestSeen` does not (`policy.ts:402-404`; P-5 scope, `guiding-principles.md:24`); T-174 states the residual.
- **Effective retained set** = `ops` minus `covered` minus the base's `reads`. A lost update is detected by `gen`: a writer re-reads `gen` just before the rename and, if it changed, retries its whole read-modify-write (the lock makes it rare; the check makes a stolen lock loud, 2.7).
- **Re-planted file:** an op can only enter through admission (it is inside the file); a copied or restored OLD store file is the restore case (scenario 5), not a silent adoption.
- **Bound, no per-key dedup, no checkpoints:** `remove` ops soft cap 64 retained (`[warn]`, status "sign a whole policy that reads them"), hard cap 256: the next is `deferred: store-full`. Deny: distinct blocks (2.2.8) of base plus retained puts at most 50, else `deferred: deny-list-full`. `covered` capped at 4096, entries leave at `until`; at the cap a policy with `reads` is refused `covered-full` naming the date the oldest leaves. File size bound: 256 ops of at most 16 KiB plus the base (at most the policy size cap): about 4 MiB worst, rewritten per admission (home scale, P-4). These are DEFAULTS until one measurement (user-approved single run, question 6) of the load cost of 256 signature checks; the daemon caches verification results by op id and digest so a document arrival re-verifies only changed ops (inference: `loadNetwork` is called per document, `documentApply.ts:138`). Nothing is evicted by a cap. Honest limit: past a cap "restrictions are always admitted" is false until a whole policy reads them; a restriction can always travel as a whole policy.
- **Clock rollback:** a target whose clock goes back can re-admit a dropped op inside its window. It only narrows (T-180).

### 2.6 Admission outcomes and the code change

| Outcome | Acked and deleted from the relay? | Reason, with the fix in the text |
|---|---|---|
| admitted | yes | none |
| `deferred` (kept, looked at every round) | no | `not-yet-valid`, `store-full`, `deny-list-full`, `store-damaged`, `base-damaged` (old-layout policy does not verify), `store-busy` (lock timeout) |
| `waiting` (kept: whole policy ahead of the target, `documentApply.ts:179-189`, `inboxLoop.ts:305-312`) | no | `waiting-predecessor`, also for a policy carrying `resets` |
| `refused` (acked, deleted, `inboxLoop.ts:247-253`) | yes | `malformed`, `bad-signature`, `wrong-target`, `wrong-mode` (`policy.ts:437-438`), `expired` (`policy.ts:459-461`), `unknown-level`, `wrong-admin-key`, `reads-mismatch`, `reads-unknown`, `fold-invalid`, `deny-list-full`, `covered-full`, `reset-not-needed`, `reset-stale` (policies) |

Deferred reasons do not exist in code today: `documentApply.ts:159,173` map only the not-yet-valid case by regex, `inboxLoop.ts:299` hardcodes `keep(... 'not-yet-valid' ...)`, and any other failure falls to `status: 'error'` (`documentApply.ts:193`), reported by `failed()` every round without acknowledging. Code change: the `deferred` result carries a closed-union `reason`; the op store throws a typed `DeferredError(reason, message)` instead of text matching; `inboxLoop` passes `result.reason` to `keep()` and to the audit event; tests per reason. A deferred op is recorded in `deferred` of the store so `op-status` answers `deferred:<reason>`. The relay drops a document after 30 days: an op still deferred at `notAfter` or relay expiry is gone; the admin's row turns `expired` with the last known reason, never silent.

### 2.7 Writers and the lock (review 4 CRIT1, review 5 HIGH2, review 6 HIGH3, HIGH4, MED6)

`installPolicy` takes no lock (`network.ts:517-545`) and is called from separate processes (`adminAllow.ts:299`, `adminAllowSet.ts:216`, `adminBlock.ts:149`, `adminCmdAlias.ts:137`, `cliNetwork.ts:735`, `policyLocal.ts:432,515,576`, and the daemon, `documentApply.ts:76`). One lock `<configDir>/policy-store` around EVERY writer of the policy line (installPolicy, op admission, reset, `store leave`) and around the read that precedes a write.

**The existing primitive (`withFileLock`, `fsutil.ts:80-120`) cannot carry this**, for four verified reasons: (1) it creates the lock file with `wx` and writes the pid afterwards (`:88-93`), so a waiter that reads in between parses an empty file, `holderIsAlive` returns false (`:65-67`), and the waiter unlinks a live holder's fresh lock; (2) two waiters that both judge a lock stale both call `removeQuietly` (`:105-107`): the second removes the first's fresh lock; (3) `process.kill(pid, 0)` is true for any live pid, including a pid reused after a crash or reboot (`:67`), and without an age bound such a lock is never taken over; (4) with the age rule at 30 s (`:100`) a live holder past 30 s is stolen from. Requirements for the new primitive (it also repairs its current user, the revocation `seen` file, `network.ts:485-489`):

1. **Atomic creation:** write `{pid, token, at}` to a unique temp file in the same directory, then publish it with an exclusive `linkSync(temp, lockFile)` (fails if the lock exists), then unlink the temp. A lock file can therefore never be seen empty. (Hard links on the Windows file system of this machine: not verified; the fallback must be named at implementation.)
2. **An empty or unparseable lock file is never judged dead by its content:** it is treated as held by a foreign or damaged writer; the waiter times out loudly naming the file ("delete it if no machine process runs"). Test for empty and for unparseable content.
3. **Staleness = holder pid dead OR lock older than 120 s** (`at` and the file mtime, compared with the waiter's clock, observed unchanged across two polls at least 1 s apart). The critical sections are only file reads and atomic writes (no network, no prompt) and last milliseconds, so a holder alive after 120 s is hung, suspended or a reused pid; taking over is then right. Process start time is not compared (no portable API: not verified). **Residual, stated (review 7 HIGH2):** a wall-clock age cannot be made immune to a suspended laptop or a forward clock jump (a live holder looks 120 s old at once); no cross-process monotonic source exists in Node. The consequences are bounded by points 3b and 3c rather than prevented.
3b. **Write verification (review 7 HIGH2):** the holder re-reads the lock and checks its `token` IMMEDIATELY before the rename of the store, and again right after it. If the token is no longer ours it fails loudly ("the lock was taken over during the write; verify the store with `machine policy store check`") and does NOT acknowledge the relay. The `gen` re-read of 2.5 alone is not atomic with the rename, so two writers could both pass it; the token checks and the read-back narrow the window to the instant between the second check and a rename by a taker that also passed its checks. This is a residual of a stolen lock, not eliminated.
3c. **Acknowledge only after read-back:** admission acknowledges the relay (which deletes the document) only after re-reading the store and finding the op (or its id in `covered`); a CLI whole policy checks that its base and `version` are the ones read back, else reports "your policy was overwritten by a concurrent writer: read and retry". An op not found is not acknowledged and is retried (admission is idempotent by id).
4. **Takeover is single-winner:** guarded by `<lock>.takeover`, created with the same atomic creation; the guard holder re-reads the lock, confirms it still carries the SAME `token` it judged stale (never an empty token: point 2), unlinks it and creates its own; a guard older than 120 s or with a dead pid is stale by the same rule.
5. **Release** removes the lock only if its `token` is still ours.
6. **Synchronous only (review 6 MED6).** `createDocumentApplier` returns a synchronous function (`documentApply.ts:134`) called synchronously by `inboxLoop.ts:287`; an async lock would need an async applier, rippling into `directDelivery` and the tests. The applier stays synchronous. The daemon path waits at most 250 ms (the sections last milliseconds), then answers `deferred: store-busy` (kept, retried at the next round); the CLI path waits up to 5 s and fails loudly naming the lock file. The 5 s blocking of the daemon event loop per document therefore cannot occur.
7. **Tests** with injected pid-liveness, clock and file system functions reproduce deterministically: empty lock, unparseable lock, two takers, reused pid with an old lock, live holder under 120 s, crashed guard, a holder whose token was taken over before its rename. No stress run.
8. **Windows error set (review 7 MED5):** the current primitive retries only `EEXIST` (`fsutil.ts:96`) and `writeFileAtomic` renames once (`fsutil.ts:25`). Unlinking a lock file another process still has open leaves it delete-pending on Windows, and the next create or link then fails with `EPERM`/`EACCES`/`EBUSY`; an antivirus scanner can make a rename fail the same way. Rule: creation, takeover unlink and the store rename retry on `EEXIST`, `EPERM`, `EACCES` and `EBUSY` with a bounded back-off (about 10 attempts, 20 to 200 ms), then fail loudly naming the file and the error code. This applies to `writeFileAtomic` for every caller (the same bounded retry around its rename). Behavior on this machine: not verified.
9. **Other writers under the lock:** the reset file (`policy-store.reset.json`, written when `policy-read` answers `store-damaged`) is written under the lock; so is `store leave`. An OLD daemon never takes `policy-store.lock`, so mixed builds on one machine are unprotected: in store mode an old build holds no policy and writes only old-layout files, which the new loader handles by precedence (2.5), and the mirror floor (2.5) refuses its stale documents. An fsync under antivirus can exceed the daemon wait of 250 ms: the other waiter defers `store-busy` and retries next round (churn, not unsafety).

**Write order, whole policy P in store mode (inside the lock):** (1) the mirror `policy-state.json` gets the new `highestSeen`; (2) fold and assert (2.4), then ONE write of `policy-store.json` (new `base`, `version`, `highestSeen` = max, `covered`, `ops` minus the dropped ones, `gen + 1`) with the token checks of point 3b; (3) the mirror gets the new `version`; (4) read-back, then the relay acknowledgement. **Op admission:** one store write (op appended, `gen + 1`; `highestSeen` unchanged, so no mirror write), read-back, then the relay acknowledgement. **Entering store mode:** write the store, then remove the old names, then acknowledge. **Old layout (no ops ever):** `installPolicy` as today, now under the lock.

The inbox `handled ids` (FIFO, 2048, `carriers.md:19`) only avoid re-work; the store's ids decide.

### 2.8 Schema marker

The marker is the file itself: a build that does not know `policy-store.json` finds no policy under the names it reads and refuses everything, loudly ("no policy installed"). `schema: 1` inside: a higher schema refuses to load. A downgrade or an old-build mode switch of a target in store mode therefore fails closed; the way out is to update the build (the store is then authoritative again, 2.5 precedence) or `resets`/whole policy if it is damaged.

### 2.9 Mode switch and key rotation

The store belongs to the ADMIN line (`policyFiles` has its own names per mode, `policyMode.ts:25-29`); local mode takes no ops (`wrong-mode`). A mode change from admin to local archives the line like the policy files (decision 68: "archived the same way", never deleted), including the store file and the reset file; `existingPolicyFiles` (`policyMode.ts:33-36`) gains both names. The mirror `policy-state.json` is NOT in that list and stays so (it is not archived today either, `policyLocal.ts:283`): `highestSeen` survives the switch, so back in admin mode a once-valid document at or below it is still refused (review 7 HIGH1b). Back to admin the list is empty until the admin signs one; the delegate confirmation says "N retained restrictions are archived with the admin policy". A mode switch by a build that does not know the store file leaves it behind: that build refuses everything anyway (2.8); when updated, the store loads by the precedence rule of 2.5 (a newer whole policy installed meanwhile by the old build wins as base; the retained ops stay on top of it, the restriction wins: correct). Admin key rotation (decision 26, not built, `_index.md:186`): until designed, retained ops signed by the old key fail verification and the machine stops, loudly; the procedure must first sign a whole policy that reads every retained op (old key), then change the pin. Open.

### 2.10 Admission with no base

A target with no policy yet admits ops: the store is created with `base: null`, nothing is allowed (every command is refused anyway), and no old file exists to remove. The first whole policy (built on version 0 or from a read) reads them as usual. A never-contacted target is not sent ops (section 7).

## 3. Status lifecycle

### 3.1 States of a restriction (page and `machine requests`)

| State | Source | Text (proposed) |
|---|---|---|
| `signed` | in the admin outbox, not sent | "Signed, not sent: mac-m2 is not known to support increments (section 7)" |
| `sent` | direct ack, or inbox store | "Sent to mac-m2 (direct / queued at the relay)" |
| `waiting` | sent, no read yet; or `deferred` with its reason | "Waiting for mac-m2 (offline since 14:02). Applied when it comes online, until 2026-12-30" / "Held by mac-m2: store-full. Sign a whole policy that reads its retained restrictions" |
| `applied` | status read: admitted | "Removed on mac-m2 as of 14:30" / "Blocked on mac-m2 as of 14:30" |
| `applied` + note | status read | `still allowed by <entry>`; "no effect now: pc-q has no own list"; "alias changed since signing: both forms are blocked"; "also removed for pc-wfollonier (own list)" |
| `applied late` | admitted after a whole policy newer than the op | "Applied 3 days late: it overrides policy version 58 (yoga6, signed after this restriction, which that policy had not read). Check that this is what you want" (signer on the next read; page notice) |
| `overridden` | a whole policy named it in `reads` | "Lifted by policy version 57 (yoga6, 14:40)" |
| `refused` | admission log | reason and fix (2.6) |
| `lost` | the next read fails `unknown-message`/`unknown-kind` | "mac-m2 no longer supports increments (older build?): update it and sign the restriction again" |
| `expired` | admin clock past `notAfter`, nothing admitted or refused | "Not applied before 2026-12-30 (last reason: store-full). Sign it again" |

Nothing is called "removed" or "blocked" before `applied`. Words align with `allow-flow-ux.md` ("Waiting -> Signed -> Delivered -> Installed").

### 3.2 Reads

Documents reach an offline machine only through the relay inbox and the daemon dials no one for documents (`carriers.md:19`): no push; `waiting` resolves when an admin machine can open a session (page poll, `machine requests`).

- **`op-status` (unsigned, cheap):** op ids in, per id `admitted | lifted | refused:<reason> | deferred:<reason> | unknown`, plus the target `now`, `opsLevel`, `retainedCount`. Ids are random 128-bit, so knowing one is the capability; no command or entry in the answer. Family of `requests-peek` (decision 178). **DISPLAY ONLY:** never grants a right, never feeds `reads`; the UI labels it "reported by mac-m2, not verified".
- **`policy-read` (admin-signed, paged):** the fetch of `policy-read-from-target.md` section 1, extended to return the signed base and the retained signed ops from the store file, per-op verification failures with id and digest, `store-damaged` and `resetToken`. The only source of `reads`. Paged by cursor (the frame cap is from that document, not re-read in code).

## 4. Clocks

No clock orders anything after admission (2.2), so skew cannot make a restriction lose. Clocks matter for the window: `issuedAt` more than 120 s ahead of the target is `not-yet-valid`, `deferred` (`clockSkew.ts:10`, `policy.ts:452-457`); `now > notAfter` is `expired` (`policy.ts:459-461`). Warnings above 30 s with both clocks and the fix reuse `clockSkewProblem` (`clockSkew.ts:13,37,43,47`), fed by the target `now` in `op-status`. A sleeping restriction can be admitted up to its `notAfter`: the 3-day default limits "applied late". Text: `mac-m2 did not apply the restriction (not-yet-valid): dated 14:40:12, mac-m2's clock reads 14:31:05. Fix the time sync of either machine (Linux: ..., Windows: ...); the op stays queued.`

## 5. Hard rules 3 and 4

Text (`threat-model.md:380-381`). Rule 3: "A peer request is executed only if it matches an allowlist entry for that peer, within its limits, after expansion of the aliases signed in the same policy body (decision 183: whole-token `<@name>` only, one pass; the caller never supplies expansion text): byte for byte for an exact entry, or, for a typed entry signed under rule 4 (decision 79, amendment to confirm by the user), with every fixed word equal and every value accepted by the whitelist of its type; no wildcard, no regex, no free command on the wire." Rule 4, first sentence: "A change that widens rights (policy, registrations, pair secrets) is applied only with a valid signature whose base version equals the current one (compare-and-set, decision 27)."

Protects: rule 3, the reviewed text and its alias expansion are one signed unit; rule 4, a widening applies only on the state the signer looked at, and replay or restore cannot widen (T-16, `threat-model.md:118`). Restrictions only narrow, so they need neither a base nor the state the signer saw; their risks are a restriction that fails open (a lost block, a lost update) and a lost restriction (restore).

**Proposed amendment, rule 4**, after the first sentence: "A restriction (removing an allow entry, adding a deny entry) is applied from a signed policy op bound to this target and valid in its window, with no base version; restrictions commute and are idempotent; a retained restriction is dropped only by a signed whole policy that names it with its digest, or by a signed reset; and a machine whose retained restrictions cannot be verified applies no policy." Lifting a block (unblock) stays a whole policy under the first sentence.

**Proposed amendment, rule 3**, after "same policy body": "; a deny entry signed in an op also carries its reviewed expansion and blocks a request that matches either that expansion or its current expansion, so a changed or removed alias never lifts a block; a removal signed in an op removes every entry whose expansion equals the removed one".

**T-16** (`threat-model.md:118`) weakened in the same step: "compare-and-set applies to whole policies; restrictions are idempotent and cannot widen; accidental loss of a restriction is detected by the integrity rule; a same-user editor of the store file and a restore of it are the residual of T-174".

**New threats (PROPOSED T-ids; last in the register is T-171)**

| Id | Threat | Control |
|---|---|---|
| T-172 | Replay or reorder of ops | commutative and idempotent; covered ids from signed `reads`; window |
| T-173 | A whole policy resurrects a removed or blocked entry (stale, blind, auto-filled `reads`, a block dropped with a stale expansion, a dropped own list); a relay copy of a dropped op re-admitted after a reset of an unparseable store or after a mode switch, overriding a deliberate re-allow (narrowing only) | restriction wins unless named; `reads` ids must be retained or covered, aggregate digest; client builds `reads` from a verified read; review lists every lifted or moot restriction; extra deny entry for a differing expansion; `covered` copied across a reset when readable; the unreadable-store and mode-switch cases are a stated residual |
| T-174 | Restored target loses ops; same-user editor rewrites the store; old build or daemon installs a once-valid document | integrity rule catches accidents only (residual, as `highestSeen`); the mirror `policy-state.json` is the rollback floor for builds that do not read the store |
| T-175 | An alias change or removal lifts a block, or a removal misses an alias-form entry | `expanded` text matched both ways (2.2, 2.4) |
| T-176 | Op signature used as a policy or the reverse | separate domain, cross-verification tests both ways (decision 68, `_index.md:89`) |
| T-177 | Downgrade or old-build mode switch ignores retained restrictions | the store file name is unknown to older builds, schema marker, warning on path (c) (2.5, 2.8, 6) |
| T-178 | Lost update or double lock holder on the policy line | atomic one-file write, `gen` check, lock primitive of 2.7 |
| T-179 | Flood, oversized store, deny cap | per-batch cap, soft and hard caps, deny within 50, `covered` cap; admin key needed to sign anything |
| T-180 | `op-status` misleading; clock rollback re-admits a dropped op; a sleeping op overrides a later re-allow | display only; narrowing only; `applied late` notice, 3-day default window |

## 6. Whole policy, fetch, and the path for sleeping or old targets (b, c)

Packages 1 and 2 of `policy-read-from-target.md` (cache and pending of decision 201 stay as built; fetch, `verifyFetchedBase`, one unlock). Additions:

- The fetch returns the retained ops; the admin folds them and fills `reads` (2.3, only from that answer). A target with no retained op needs no `reads` and no body version 6.
- A whole policy with `baseVersion` ABOVE the target's version WAITS (`documentApply.ts:179-189`, `inboxLoop.ts:305-312`); one with a LOWER base is refused `stale-base` and deleted.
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

**1. Asleep target.** mac-m2 (recorded capable) asleep. User removes `systemctl restart nginx`: one passphrase, no read. Op `signed` -> `sent` (inbox) -> `waiting (asleep since 12:10)`. It wakes; the inbox loop admits it under the lock (one store write); the entry no longer matches. Next read: `Removed on mac-m2 as of 14:30`. Past `notAfter`: `expired`, "Sign it again".

**2. Old-build target.** The user blocks `rm -rf`. The direct attempt answers `unknown-kind` (`directDelivery.ts:133-134`) or `unverified` (`:61`); mac-m2 is offline and not known capable: nothing is sent. The admin says: "mac-m2 is not known to support increments. (1) Update it (`machine cli update` on mac-m2); this restriction stays signed here until 2026-12-30. (2) Send a whole policy with the block, built on your last verified copy (version 12, read 3 days ago); mac-m2 refuses it with its version if it changed. [1/2/cancel]". Nothing is queued as an op.

**3. Two admin machines.** yoga6 removes X, thinkcentre blocks Y, neither reading the other. Both ops are admitted in any order and apply. Each admin sees its own `applied` and the other's op on the next read. Lifting block Y is a whole policy built from a read that includes thinkcentre's block, so the two can never race.

**4. Replay.** The same op twice: `already applied`. An op named in a later policy's `reads` arrives again: ignored, `lifted`. Past `notAfter`: `refused: expired`.

**5. Restored target.** The backup predates `remove X`. A restored store file loses the restriction (T-174 residual) until the admin reads (X shows allowed) and signs it again. A store file that no longer parses or verifies: every command refused naming the file; recovery by `resets` (token bound to that file's digest) or, if only some ops fail, `reads` for them.

**6. Whole policy signed after a remove, two removers.** yoga6 signs r1 and thinkcentre r2, both `remove X`, both retained. The admin reads `[r1, r2]` and builds v57 re-allowing X with `reads [r1]` only: r1 dropped, r2 stays on top, X NOT allowed, status "X not in force: removed by thinkcentre (r2), not read by this policy"; the admin reads again and signs with both. A policy built before r1 arrived (`reads []`) that contains X applies for its other entries; X stays removed. A re-allow after seeing both names both with digests: X allowed, both `lifted by policy v58`.

**7. Own list.** `remove defaults X` (scope all) retained. A whole policy later gives Q an own list seeded from a stale copy containing X: the retained remove still applies to Q's list. `remove peers.Q X` when Q has no own list: admitted, "no effect now: pc-q has no own list, X is allowed for it by the defaults". If Q has an own list holding X, the remove applies; a later policy that drops Q's own list is shown in its review as lifting that remove and Q falls back to the defaults.

**8. Block with an alias, alias changed, then dropped.** `put deny <@flow> worker`, `expanded` `node /opt/flow.js worker`; `flow` later changes (signed whole policy, approval lists the deny use). Both forms stay blocked while the op is retained. The admin reads and signs a policy naming the op: because `expanded` differs from the current expansion, the builder adds a second deny entry with the old text; the review says "block keeps both expansions".

**9. Op that fails verification (45 days later).** Only the inner signed op is stored and re-checked (signature, key id), so the 30-day envelope does not matter (`document.ts:195,412`). If one op fails (key changed): every command refused, the op id and digest listed; `policy-read` returns them and a policy with `reads` for them restores a valid state. If the file itself is unparseable: `resets`.

**10. Caps.** 64 retained removes: `[warn]`. 256: the next is `deferred: store-full` (kept in the inbox, `op-status` says so; at `notAfter` the row turns `expired` with the reason). Deny: distinct base plus retained blocks at most 50; the 51st is `deferred: deny-list-full`. A blind whole policy with 45 distinct blocks while 8 retained puts exist is refused `deny-list-full` naming them.

**11. Concurrent writers.** The daemon admits r2 while `machine admin allow` installs a whole policy on the same machine: the second writer waits (CLI 5 s) or defers `store-busy` (daemon 250 ms). A crashed CLI's lock is taken over after its pid is dead or 120 s passed; a stolen-from slow holder fails on the `gen` check, loudly. Either order leaves r2 effective or covered by that policy's `reads`.

**12. Late restriction.** r1 (signed Monday) reaches a machine that slept until Thursday; yoga6 had re-allowed X in v58 on Wednesday after a read that never saw r1. r1 applies on top of v58: X removed; both admins see `applied late: overrides policy version 58`.

**13. Crash during a whole policy.** Store mode: the single store write happened or did not; if not, the relay copy was not acknowledged and P applies when retried. Old layout (no ops ever): the existing three-write window (2.5) can wedge the target after step 1; it is stated, and the stale-base/rollback refusal names both versions (`policy.ts:466,470`).

**14. Entering store mode, crash.** The first op is admitted: the store is written, the process dies before the old names are removed: the next load sees the store (authoritative), removes the old names, and the op is retried from the inbox (not acknowledged), a duplicate by id. An older build started in that window would read the old-name v56 file without the op (the hazard of the deny rename, `network.ts:535-540`, accepted there for "never a moment without a policy"); a double fault.

## 9. Rejected (moved out of v0.3, kept for the record)

| Item | Why |
|---|---|
| Allow increments (puts that widen) | User decision: allows stay whole policies with fetch |
| Clock last-writer-wins for allows, `(at, id)` tie rules | Same; clocks decide nothing in the kept design |
| Causal `saw` for allows, `supersedes` closure | Needed only to order concurrent widenings. Kept ONLY as `reads` (whole policy) |
| Unblock as an op, `saw` of an unblock (v0.4 to v0.7) | Widening; retention, replay and `base:<v>` ids were undefined; a whole policy with fetch needs none of it (review 7 MED9) |
| Per-op `reads` entries `{id, sha256, notAfter}` (v0.5 to v0.7) | Too large for a sealed document at 256 retained ops; ids plus one aggregate digest, partial reads allowed |
| `reads` for ids the target never held | No legitimate producer; refused `reads-unknown` |
| `highestSeen` only inside the store (v0.7) | Old daemons and downgraded builds, mode switches and resets lose the floor; the mirror `policy-state.json` stays |
| Checkpoint op with `covers` | Compaction was its only job; replaced by "a whole policy that names retained restrictions with their digest drops them" |
| Strictness of limits among concurrent puts; own-list marker, generation keys, renew ops | No widening puts |
| Alias hash binding for allow entries | Allows are whole policies; for deny, `expanded` text instead |
| Per-key dedup of retained ops (v0.4) | Lost a restriction when `reads` named only one of two |
| Tombstone retention of 90 days | A time drop is a widening; retained restrictions end only by `reads` or `resets` |
| Target-signed reports | No push path exists (`carriers.md:19`); `op-status` is display only |
| "The CLI goes through the daemon" for the writer rule | False (callers of `installPolicy`, 2.7); a lock replaces it |
| The existing `withFileLock` as is | Empty-file race, double takeover, reused pid, live-holder steal (2.7) |
| Async lock variant and async applier | Ripples through `directDelivery` and tests; short sync wait plus `store-busy` instead |
| One file per op, separate op state, third base file name (v0.4 to v0.6) | Needed a six-step crash-ordered write, a version cross-check that contradicted it, delete failures and loader retries; one atomic store file replaces all of it |
| Time-expiring or unbound reset token | Would die while a policy waits, or reset a store that was repaired meanwhile |
| Deferring or re-opening the hybrid | Decided by the user; not on the table |

## 10. Costs and open decisions

### 10.1 Work packages (TDD, machine-core first, P-7)

| # | Package |
|---|---|
| 1 | Core: op body and digest, sign/verify, strict parser, pure `foldRestrictions` (equivalence, own lists, scope, no-own-list effect, deny identity by expansion, deny `expanded`), `reads` (`{ids, digest}`, counted by `checkPolicySize`) and `resets` in the policy body (v6), `applyPolicy` handling incl. `deny-list-full`, `covered-full`, `reads-mismatch`, `reads-unknown`, `fold-invalid`, `reset-*` and the reset `baseVersion` rule; alias-free fold of retained blocks; property tests (any order and duplicate give one state) |
| 2 | Lock primitive: atomic creation, empty-lock rule, 120 s age bound, guarded single-winner takeover, token checks before and after the rename, read-back before acknowledging, Windows retry set in the lock and in `writeFileAtomic`, sync with short daemon wait; deterministic tests with injected functions; migrate the revocation `seen` user |
| 3 | Store file: schema, `gen`, atomic write, the mirror (`policy-state.json`, written before the store, never archived), loader (verification, integrity rule, precedence and tie rule with old names), entering store mode (verified base only), `machine policy store leave`, `installPolicy` under the lock, adaptation of `policyReadView.ts`, mode-switch archive (store and reset file, not the mirror), reset file, `policyFiles`/`existingPolicyFiles` |
| 4 | Admission and delivery: kind in `DOCUMENT_KINDS` and the applier; typed `deferred` reasons through `documentApply.ts` and `inboxLoop.ts`; caps; `deferred` log for `op-status`; verification cache; loader cost measurement (user-approved single run) |
| 5 | Frames: `op-status`; `policy-read` returns retained ops, failures, `store-damaged`, `resetToken` (inside package 2 of the fetch design) |
| 6 | Admin: outbox, capability level, `admin allow --remove`/`block` emit ops, `buildReads` from a verified answer only, second deny entry for a differing expansion, review diff against the folded state, path (c) choice and downgrade warning, states on page and CLI, browser twin and extension summary (`browser-signer-extension.md` not read), spec rows |

The hybrid as decided = these 6 packages for (a) plus the 5 of the fetch design for (b) and (c) (WP2-WP6 of `policy-read-from-target.md`): 11. Order of work: package 2 (lock) and package 1 (core) first.

**Is the write-order and crash-safety area closed?** With the single store file: yes for store mode, with one limit. Every multi-step ordering of v0.6 (`highestSeen`, base, state, version, delete op files, remove stale names) collapses to one atomic rename, which removes review 6 HIGH1, HIGH2, MED7 and MED9 and reduces MED10 to the one-time entry window (scenario 14) and MED11 to the per-op listing. What remains: the old layout keeps today's three-write window for targets that never admitted an op (2.5), the lock must be rebuilt (package 2), and the store is rewritten whole on each admission (bounded at about 4 MiB, home scale). Cost of the simplification: ONE more layout while a target is in store mode (two layouts coexist across targets), and a store file name unknown to older builds. I judge it the right trade; open question 8 decides whether the old layout is also moved to the store file.

### 10.2 Open questions (one per line, recommendation after the dash)

1. Unblock is a whole policy, not an op (the one deviation from your list under (a), stated as the rule of this design): confirm? - yes: a widening op needs causal context, retention and replay rules that nothing else needs.
2. Body version 6 for `reads`/`resets`: accept this document change? - yes (the alternative refuses whole policies while restrictions are retained, which blocks re-allowing).
3. Default caps (soft 64, hard 256, deny within 50, `covered` 4096) until the loader measurement: accept? - yes.
4. A restriction to a target not known capable goes as a whole policy on the last verified copy (choice in the refusal): accept? - yes.
5. `remove` on defaults applies to own lists too (`scope: all` default), changing today's "untouched and named": accept? - yes, it only narrows and is shown at signing.
6. Approve one measurement run of 256 signature verifications on this machine (for the final caps)? - yes, single run.
7. Admin key rotation must first empty the store with a whole policy: accept until rotation is designed? - yes.
8. OPTION, NOT YET ASKED OF THE USER: move EVERY install (not only targets with ops) to the single store file. It would fix today's three-write wedge (`network.ts:531-541`), but makes any older build refuse everything after an install. Review 7 HIGH1 does NOT force it: the mirror gives rollback protection in store mode. Default if not asked: no; state the wedge in `getting-started.md` and give it a local recovery command.
9. Lock stale bound of 120 s and daemon wait of 250 ms: accept? - yes.

## 11. Review answers

### Review 7 (v0.7 to v0.8)

| # | Finding | Answer |
|---|---|---|
| HIGH1 | `highestSeen` only in the store: old daemon or downgrade installs a once-valid v57; mode switch loses it; `store leave` and `resets` have no order | Confirmed (`network.ts:531-541` is the only writer of `policy-state.json`; `existingPolicyFiles` lists the two policy files only, `policyMode.ts:33-36`; `policyLocal.ts:283`). Fixed (2.5 "The mirror", 2.9, `store leave` order, reset 2.3): the mirror stays, is written before the store, never archived, is the floor for builds that do not read the store; in store mode the checks use the store, so no wedge. Does NOT require Q8 |
| HIGH2 | `gen` re-read not atomic with the rename; wall-clock age after suspend or a clock jump; acknowledged then lost | Confirmed in substance (lock age is wall-clock, `fsutil.ts:100`). Fixed as far as possible (2.7 points 3, 3b, 3c): token check before and after the rename, acknowledge only after read-back, two-poll staleness. Not eliminated: no cross-process monotonic clock in Node; the residual (a stolen lock plus an interleaving) is stated, not closed |
| HIGH3 | A policy with full `reads` exceeds the sealed 64 KiB; `reads` of unretained ids has no producer | Confirmed (`document.ts:30`; per-op entries about 150 B). Fixed (2.3): ids plus one aggregate digest (about 26 B per id), partial reads allowed so a full store drains over several policies, `reads-unknown` for ids never held, `checkPolicySize` counts the bytes. The 48 KiB clear-text figure is an inference |
| HIGH4 | `resets` baseVersion undefined; a damaged store reveals no version | Fixed (2.3): `resetBase = max(mirror.version, mirror.highestSeen)` stored with the token; P must carry it as `baseVersion` and so a `version` above the floor (`policy.ts:371,462-471`) |
| MED5 | Windows `EPERM`/`EACCES`/`EBUSY` not retried; rename under antivirus | Confirmed (`fsutil.ts:96` retries only `EEXIST`; `fsutil.ts:25` renames once). Fixed (2.7 point 8): retry set and bounded back-off for the lock and for `writeFileAtomic`. Not verified on this machine |
| MED6 | Fold-time assert can lock the machine out after a legitimate policy (alias removal vs a retained deny op) | Confirmed in principle (`policy.ts:254`, `command-aliases.md:92` guard base entries only). Fixed (2.4): retained blocks fold as alias-free entries (reviewed and current expansion), fold and assert before commit, `fold-invalid` refusal |
| MED7 | Layout collisions: tie at equal version; store entry on a damaged old-layout policy | Fixed (2.5): the store wins a tie and the old file is archived with a warning; entry only on a verified base (`deferred: base-damaged`) |
| MED8 | Replays after a reset or mode switch (covered archived) | Partly fixed (2.3): `covered` copied across a reset when the old file parses; the unparseable and mode-switch cases are a stated residual in T-173 (narrowing only) |
| MED9 | Unblock as an op undefined | Fixed by rule (1, 2.1, 2.2.6, 5, section 9): unblock is a whole policy. This deviates from the user's list under (a); marked as question 1 |
| INFO1 | `covered.until` vs the 30 s envelope skew; off by one | Fixed (2.3): inner window `now > notAfter` (`policy.ts:459`), `until = notAfter + 30 s` (`document.ts:38,411-412`) |
| INFO2 | A reset-file write on `policy-read` must take the lock | Fixed (2.7 point 9) |
| INFO3 | Old daemon never takes the lock | Stated (2.7 point 9): the new loader's precedence and the mirror floor protect |
| INFO4 | 4 MiB rewrite per op, fsync under antivirus beyond the 250 ms wait | Accepted as churn not unsafety (2.7 point 9) |
| Q8 | Single store file for every install | Kept as a labelled option, not asked (10.2 question 8) |

### Review 6 (v0.6 to v0.7)

| # | Finding | Answer |
|---|---|---|
| HIGH1 | 2.8 version cross-check contradicts the write order; a loader between steps 2 and 4 gets `store-damaged` | Confirmed (the v0.6 text is self-contradictory). Fixed (2.5): one store file replaces the order and the cross-check |
| HIGH2 | Scenario 13 wrong: re-sent P is refused `rollback` after a crash following `highestSeen` | Confirmed (`policy.ts:469-471`; `policy-read-from-target.md:71`; `network.ts:531-541` is today's 3-step order, same wedge today). Fixed for store mode (2.5, scenario 13); the old layout's existing wedge is stated and left to open question 8 |
| HIGH3 | Lock created empty, a waiter unlinks a live holder | Confirmed (`fsutil.ts:88-93` creates then writes; `holderIsAlive` returns false for NaN, `:65-67`; unlink `:100,105-107`). Fixed (2.7 points 1, 2, 4, tests): atomic temp-and-link creation, an empty or unparseable lock is never judged dead, takeover compares a real token |
| HIGH4 | pid-only liveness: reused pid, crashed guard, restrictions deferred until relay expiry | Confirmed (`fsutil.ts:67`). Fixed (2.7 point 3): age bound of 120 s plus pid check; process start time not compared (no portable API; not verified); a crashed guard follows the same rule |
| HIGH5 | `resets` not bound to what the admin saw; survives repair | Confirmed. Fixed (2.3): token bound to the damaged file digest, refused `reset-not-needed` if the store verifies clean and `reset-stale` if the digest changed |
| MED6 | Async lock vs synchronous applier | Confirmed (`documentApply.ts:134`, `inboxLoop.ts:287`). Fixed (2.7 point 6): applier stays sync, daemon waits at most 250 ms then `store-busy`; async variant rejected (section 9). The earlier claim of an async variant is withdrawn |
| MED7 | Deleting op files can fail (antivirus) and a file is re-adopted | Gone: ops are embedded in the store file (2.5); no separate file to delete or re-adopt |
| MED8 | `remove peers.Q` lost when a later policy drops Q's own list | Confirmed (`policy.ts:580-583`). Listed (2.2.4, scenario 7): the review of that policy lifts it, the op shows `no effect now` |
| MED9 | Return to old file names not in the write order | Fixed (2.5): store mode is sticky, left only by `machine policy store leave` with its own crash rule |
| MED10 | A crash leaves the old-name v56 readable by an old build | Reduced to the entry window (2.5, scenario 14): same order and same accepted hazard as the deny rename (`network.ts:535-540`); no longer present on every install |
| MED11 | A missing listed op file cannot be repaired by `reads` | Gone with embedded ops; a single failing op is listed with id and digest and dropped by `reads` (2.3, 3.2); only an unparseable file needs `resets` |
| MED12 | Deny cap "distinct" undefined | Fixed (2.2.8): same shell and same expansion; counted and folded by that identity; an over-cap fold is `store-damaged` |
| INFO1 | `waiting` is `documentApply.ts:179-189` | Confirmed; citations corrected (2.6, 6) |
| INFO2 | Old-build mode switch or downgrade gives `store-damaged` with no path | Reworked (2.8, 2.9): the old build refuses everything, the updated build loads the store by the precedence rule; no `store-damaged` from the old layout |
| INFO3 | `covered.until` from client-supplied `reads.notAfter` | Fixed (2.3): for ids not retained use the longest window |
| INFO4 | sha256 of the signed op undefined | Defined (2.1): canonical JSON of `{body, signature}`; the canonicalizer function not read |
| INFO5 | Key rotation open | Stays open (2.9, question 7) |

### Earlier reviews

Reviews 1 to 5 (v0.2 to v0.6): allow-side designs are in section 9; restriction-relevant answers (inner signed op and the 30-day envelope, `expanded`, reasons table, schema marker, lock, no dedup, equivalence, own lists, `reads` digests, deny cap, mode switch, typed deferred reasons, loader and writer concurrency) are folded into 2.1 to 2.10.

## Not verified

No code or tests run. Added in v0.8: `policyMode.ts` 25-36, `policyLocal.ts` 240-290 (grep lines), `policyReadView.ts` 31-33, `document.ts` 402-412, `fsutil.ts` 1-35 (grep). Not verified in v0.8: Windows delete-pending behavior of lock files and `EPERM`/`EBUSY` on this machine, whether a monotonic cross-process source exists, the size of a sealed 64 KiB document in clear text (48 KiB is the reviewer's figure), `policyReadView.ts` beyond its error lines, `policyLocal.ts` switch flow beyond the grep lines, `checkPolicySize` accounting. Earlier: `fsutil.ts` 9-23, 40-135 (`writeFileAtomic`, `holderIsAlive`, `withFileLock`); `documentApply.ts` 128-200; `inboxLoop.ts` 236-320; `network.ts` 485-560, 575-612, 66-78; `policyMode.ts` 15-42; `policy.ts` 236-262, 355-660; `document.ts` 24-38, 190-198, 400-445; `directDelivery.ts` 56-64, 126-136; `carriers.md` rows and lines 15-30, 60-72; `clockSkew.ts`; `command-aliases.md`; `policy-read-from-target.md:71`. Not verified: the rename step of `writeFileAtomic` (read to line 23), hard links on this machine's Windows file system, process start time APIs, whether the daemon and the CLI contend on the same files in practice, how an older build behaves with no policy file beyond `network.ts:603-609` and `policyMode.ts:19-22`, relay behavior for an unknown kind, whether `hello` carries the build, load cost of 256 signatures and of rewriting a 4 MiB store, the canonicalizer behind `signDocument`, `readEntryText`, the frame cap and paging (from `policy-read-from-target.md`), webcrypto twin, `browser-signer-extension.md`, the exact review-6 text (known only through the coordinator's summary), `policyEdit.ts` `peersWithOwnList` beyond its field comment, `getting-started.md` (searched by the option doc, no recovery section found).
