# Policy restrictions as signed increments (hybrid): candidate design

**Status:** candidate v0.5, 2026-12-23. Spec only, nothing built. User decision ("go avec option 2"): HYBRID.
**Changelog:** v0.5 after review 4. Cross-process lock around every writer of the policy store (`withFileLock`); an unlisted valid op file counts as admitted; no per-key dedup (each op kept, `reads` names each); `remove` applies to every list holding an equivalent entry and matches by expansion; `reads` entries are `{id, sha256, notAfter}` built from a `policy-read` answer only; signed `resets` token for a damaged store; deny cap shares `MAX_DENY_ENTRIES`; defined write order and file names (three names); per-line store and mode switch; late-restriction notice; waiting-predecessor described. v0.4 = scope cut to restrictions; allow increments, clocks, checkpoints in "Rejected" (section 9).
**Citations:** `file:line` = read in this pass. "(option doc)" = `policy-deltas-option.md`. "(inference)" = not verified in code.
**Terms:** **op** = one signed restriction batch for one target. **Retained** = kept by the target until a whole policy reads it. **Fold** = effective lists from the base layer and the retained ops.

## 1. Summary

| Kind of change | Mechanism |
|---|---|
| (a) Restrictions: remove an allow entry, block (deny entry added) | Signed op. No read before signing, no base version. Commutes. Goes through the inbox to a sleeping target that is known to support ops |
| (a+) Unblock (deny entry removed) | Listed by the user under (a) but it WIDENS: open question 1 (recommendation: whole policy) |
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
| `issuedAt`, `notBefore`, `notAfter` | admission window, default 7 days (`policyEdit.ts:32`), at most 30 days (`document.ts:195`); admission only, never re-checked at load |
| `items` | at most 32: `{ list, shell, text, action, expanded, scope?, saw? }` |

`list` = `defaults`, `peers.<uuid>` or `deny`. `action` = `remove` (allow lists), `put` (deny only = block), `unblock` (deny only, a+). `text` as signed (alias form kept). `expanded` = the one-pass expansion of `text` at signing, a plain line without `<@` (required on `remove` and `put`, 2.4). `scope` (`remove` on `defaults` only) = `all` (default) or `list` (2.2). `saw` (`unblock` only) = ids of the blocks it lifts, or `base:<version>`.

### 2.2 Fold

Effective state = base layer (the last whole policy) with retained restrictions applied:

1. Restrictions commute and are idempotent: any arrival order, any duplicate, same state. No clock decides anything after admission.
2. **Equivalence (review 4 MED11):** a `remove` removes every entry of the affected lists whose text equals the item `text` OR whose expansion (current aliases, `entryExpansion`, `policy.ts:595`) equals the item `expanded`, same shell. Removing the expanded text therefore removes an alias-form entry that expands to it. A command still allowed by a non-equivalent entry (a typed entry that matches it) is reported `still allowed by <entry>`, never "removed".
3. **Own lists (review 4 HIGH3):** an effective list is the peer's own list when it has one, else the defaults (`policy.ts:580-583`). A `remove` on `defaults` with `scope: all` applies to the defaults AND to every own list holding an equivalent entry, including an own list a later whole policy creates or seeds from a stale copy, unless that policy reads the op. `scope: list` applies only to the defaults. `peers.<uuid>` applies to that list only. Today `admin allow --remove` leaves own lists untouched and names them (`policyEdit.ts` `peersWithOwnList`, decision 54); with `scope: all` the signing review lists the peers whose own list holds the entry in the last read ("also removed for pc-wfollonier").
4. A `put` deny is a block for every list. A `remove` of a key absent from the base is kept (a later blind whole policy could add it, scenario 6).
5. `unblock` loses to any block it did not name in `saw`.
6. NO per-key dedup (review 4 HIGH2): every distinct op is retained under its own id. Two removes of X by two admins are two retained ops; X is removed while either remains. A whole policy that reads one and not the other leaves X removed (scenario 6).

### 2.3 Whole policy against retained restrictions (`reads`)

A whole policy built from a fetch (`policy-read-from-target.md` section 2) carries `reads`: one entry `{ id, sha256, notAfter }` per retained op it folded, where `sha256` is the digest of the signed op as the answer returned it and `notAfter` is the op's. New body field: body version 6 exists only for it (the lowest-version rule, `policy.ts:357-367`; an older build refuses an unknown field, fail closed). On applying P (after the usual checks, `policy.ts:419-473`):

- a retained op named in `P.reads` with a matching `sha256` is dropped; a named op with another digest is refused (`reads-mismatch`, nothing applied);
- the ids stay `covered` until `notAfter` plus `DOCUMENT_SKEW_SECONDS` (`document.ts:38`), taken from the signed entry, so an op not yet retained (it arrives later) is ignored too, and the covered window is computable for any id;
- ops not named stay on top of P: the restriction wins and P's status says "N entries are not in force: removed by yoga6 at 14:31, which this policy had not read";
- ops whose key P re-allows but that P names are dropped: that is the re-allow of an admin who read them. The review (CLI and page) diffs P against the FOLDED read state and lists every restriction and block it lifts as a widening ("this lifts: remove X (yoga6), block Y (thinkcentre)"), so naming a deny op without keeping its entry is a visible unblock (review 4 HIGH5), never silent.

**Attestation (review 4 HIGH6):** the target cannot prove the admin client read anything. The rule is enforced in the client: one function in machine-core builds `reads` only from a verified `policy-read` answer (never from the outbox or `op-status` ids), and the policy `baseVersion` must equal that answer's base version (compare-and-set already). Not enforceable by the target against a modified client; a hostile client holds the admin key anyway.

**Signed reset (review 4 HIGH4):** if the store cannot be read, `policy-read` answers `store-damaged` with the op files found (each signed, so ids and digests can be listed) and a random `resetToken` kept by the target (apart file, 10 minutes). A whole policy may carry `resets: <token>`; the target then moves the whole op store aside (`policy-ops.archived-<time>/`, never deleted: decision 68 convention, `_index.md:89`), applies P, and starts an empty store. The review states "this drops every retained restriction of mac-m2 without reading them". Used only when the ordinary `reads` cannot be listed.

### 2.4 Deny and remove carry their expanded text

An entry whose alias cannot be expanded never matches (`matchesLine`, `policy.ts:617-625`); for a deny that is fail OPEN, and a hash cannot be expanded back (`matchDeny`, `policy.ts:642-654`). A deny item carries `text` and `expanded`; a request is blocked if the entry matches with the current aliases OR a pseudo-entry built from `expanded` and an empty alias table matches (same matcher, same parse as a typed or exact entry). An alias removed or changed never lifts a block. `expanded` is validated at admission (printable, at most 2048 characters, no `<@`, `MAX_COMMAND` `policy.ts:151`). Two blocks with the same `text` and different `expanded` are two ops.

### 2.5 Retention, bound, integrity

- **Stored:** the inner signed op in `policy-ops/<id>.json`; apart state `policy-ops-state.json` `{ schema: 1, retained: [{id, sha256}], covered: [{id, until}], admissions: last 512, reset?: {token, exp} }`, kept apart like `highestSeen` (`policy.ts:402-404`). The envelope is discarded after admission: an envelope lives at most 30 days (`document.ts:195`) and is refused `expired` after (`document.ts:412`). A policy has the same shape: only the inner `SignedPolicy` is stored and the loader checks the signature, not dates (`network.ts:539`, `loadPolicyFile` `:585-598`).
- **Effective retained set = valid op files not in `covered` and not in the current base's `reads`.** An op file that verifies but is NOT listed in the state counts as admitted (narrowing is always safe), unless covered (review 4 CRIT1: a lost update of the state file cannot lose a restriction; a crash between writing the file and the state is repaired at the next load). Dropping is therefore a function of signed data (`reads`, op files) plus the covered list.
- **Re-verified at every load:** signature in domain `machine/policy-op/v1`, `adminKeyId` equals the pinned key, `target` equals this machine, sha256 equals the state when listed. Dates are not re-checked.
- **Integrity rule:** an op LISTED in the state whose file is missing or does not verify puts NO policy in force: every command refused, loudly, naming the file (as a damaged policy, `network.ts:585-598`). Never "inactive": skipping a removal or block fails open. A state file that cannot be read is the same (own reader that returns `store-damaged`; `readJsonObject` throws `corrupt or invalid`, `network.ts:66-78`, which must not be used here because the throw would stop the whole load without naming the way out).
- **Recovery:** `policy-read` answers `store-damaged` listing the files found; the admin signs a whole policy with `reads` for them (2.3), or `resets` when nothing can be listed.
- **Bound (no per-key dedup, no checkpoints, so no resurrection by compaction):** `remove` ops: soft cap 128 retained (`[warn]` and the status "sign a whole policy that reads them"), hard cap 1024 (the next one is `deferred: store-full`). Deny puts: the effective deny list is capped at `MAX_DENY_ENTRIES = 50` (`policy.ts:75`), so retained puts are admitted only while base deny entries plus retained puts stay at or under 50, else `deferred: deny-list-full` ("unblock or remove blocks you no longer need, in a whole policy"); a whole policy that reads retained deny puts must keep the entries it still wants within its own 50. `covered` is capped at 4096 and entries leave at `until`. Nothing is evicted by a cap. Honest limit: past a cap "restrictions are always admitted" is false until a whole policy reads them; a restriction can always travel as a whole policy, which these caps do not govern. Load cost of 1024 signature checks: not measured.
- **Clock rollback:** a target whose clock goes back can re-admit a dropped op inside its window. It can only narrow (T-180 below).

### 2.6 Admission outcomes

| Outcome | Acked and deleted from the relay? | Reason, with the fix in the text |
|---|---|---|
| admitted | yes | none |
| `deferred` (kept, looked at every round, `inboxLoop.ts:259-262`) | no | `not-yet-valid` (clock, `policy.ts:452-457`); `store-full`; `deny-list-full`; `store-damaged` |
| `refused` (acked, deleted, `inboxLoop.ts:247-253`) | yes | `malformed`, `bad-signature`, `wrong-target`, `wrong-mode` (`policy.ts:437-438`), `expired` (`policy.ts:459-461`), `unknown-level`, `wrong-admin-key`, `reads-mismatch` (a policy) |

A refused op is gone from the relay; the admission log (last 512) is how the admin still learns why (`op-status`, 3.2). Today `deferred` exists only for not-yet-valid.

### 2.7 Writers and the lock (review 4 CRIT1)

Today `installPolicy` takes no lock (`network.ts:517-545`) and is called from separate processes: `adminAllow.ts:299`, `adminAllowSet.ts:216`, `adminBlock.ts:149`, `adminCmdAlias.ts:137`, `cliNetwork.ts:735`, `policyLocal.ts:432,515,576`, and the daemon through the applier (`documentApply.ts:76`). So "the CLI goes through the daemon" was false. Rule: one lock file `<configDir>/policy-store` through `withFileLock` (cross-process, stale-holder takeover, loud refusal on timeout, `fsutil.ts:80-100`, already used for the revocation `seen` file, `network.ts:32,485-489`) around EVERY writer of the policy line: `installPolicy` (all call sites inherit it), op admission, the `resets` move, and the state reads that precede a write. Loads do not lock: every file is replaced atomically (`writeFileAtomic`) and the loader tolerates a state older than the files (the rule of 2.5). The lock covers a single read-modify-write; it is not held while waiting for the relay (admission acks after the lock is released).

**Write order, whole policy P (with or without `reads`)**, inside the lock: (1) write P under the file name chosen in 2.8; (2) write the state (`covered` += `P.reads`, `highestSeen`, version); (3) delete the op files named in `P.reads`; (4) remove the stale base names. A crash after (1) leaves P in force and `P.reads` already drops its ops (the loader derives it, 2.5); steps 2 to 4 are cleanup the next writer repeats. **Write order, op admission:** (1) if this is the first retained op, rewrite the base under the marker name (2.8) and remove the old names, and only then (2) write the op file, (3) write the state, (4) acknowledge the relay. A crash before (2) leaves the op unacknowledged in the inbox (retried).

The inbox `handled ids` (FIFO, 2048, `carriers.md:19`) only avoid re-work; the op store's ids decide, so the two sets cannot diverge in effect.

### 2.8 Schema marker and file names (review 4 MED7, MED8)

An older build that ignores retained restrictions would enforce the base layer and fail OPEN. Precedent: the deny list (`policyMode.ts:19-22`, `network.ts:535-541`). `installPolicy` today picks `policy-deny.json` when blocks exist and `policy.json` otherwise, and `removeStalePolicyFile` knows two names (`network.ts:538-540,547-554`). New rule: while ANY op is retained (after the drop of step 3 above), the base is written under a THIRD name (proposal `policy-ops.json`) and both other names are removed; `removeStalePolicyFile` becomes a loop over the other two names; the loader reads all three and the higher version wins (`network.ts:603-609`). A build that does not know the name finds no policy and refuses everything. When the store is empty the base goes back to the old names by the existing rule. `policyFiles` and `existingPolicyFiles` (`policyMode.ts:25-36`) gain the third name and the store directory. `policy-ops-state.json` carries `schema: 1`; a build that finds a higher schema refuses to load.

### 2.9 Mode switch and key rotation (review 4 MED10)

The op store belongs to the ADMIN line (`policyFiles` has its own names per mode, `policyMode.ts:25-29`); local mode takes no ops (`wrong-mode`). A mode change from admin to local archives the line like the policy files (decision 68: "archived the same way", never deleted), including `policy-ops-state.json`, `policy-ops/` and the third base name; back to admin the list is empty until the admin signs one (decision 68 wording), and the retained restrictions stay archived: the admin is told in the delegate confirmation ("N retained restrictions are archived with the admin policy"). Admin key rotation (decision 26, not built, `_index.md:186`): until it is designed, retained ops signed by the old key fail verification and the integrity rule stops the machine, loudly. The rotation procedure must therefore first sign a whole policy that reads every retained op (under the old key) and so empties the store, then change the pin. Open.

## 3. Status lifecycle

### 3.1 States of a restriction (page and `machine requests`)

| State | Source | Text (proposed) |
|---|---|---|
| `signed` | in the admin outbox, not sent | "Signed, not sent: mac-m2 is not known to support increments (section 7)" |
| `sent` | direct ack, or inbox store | "Sent to mac-m2 (direct / queued at the relay)" |
| `waiting` | sent, no read yet; or `deferred` | "Waiting for mac-m2 (offline since 14:02). Applied when it comes online, until 2026-12-30" |
| `applied` | status read: admitted | "Removed on mac-m2 as of 14:30" / "Blocked on mac-m2 as of 14:30" |
| `applied` + note | status read | `still allowed by <entry>`; "alias changed since signing: both forms are blocked"; "also removed for pc-wfollonier (own list)" |
| `applied late` | op admitted after a whole policy newer than the op | "Applied 3 days late: it overrides policy version 58 (yoga6, signed after this restriction, which that policy had not read). Check that this is what you want" (review 4 MED12; shown to the signer on the next read and as a page notice) |
| `overridden` | a whole policy named it in `reads` | "Lifted by policy version 57 (yoga6, 14:40)" |
| `refused` | admission log | reason and fix (2.6) |
| `lost` | the next read fails `unknown-message`/`unknown-kind` | "mac-m2 no longer supports increments (older build?): update it and sign the restriction again" |
| `expired` | admin clock past `notAfter`, nothing admitted or refused | "Not applied before 2026-12-30. Sign it again" |

Nothing is called "removed" or "blocked" before `applied`. Words align with `allow-flow-ux.md` ("Waiting -> Signed -> Delivered -> Installed").

### 3.2 Reads

Documents reach an offline machine only through the relay inbox and the daemon dials no one for documents (`carriers.md:19`): no push; `waiting` resolves when an admin machine can open a session (page poll, `machine requests`).

- **`op-status` (unsigned, cheap):** op ids in, per id `admitted | lifted | refused:<reason> | deferred:<reason> | unknown`, plus the target `now`, `opsLevel`, `retainedCount`. Ids are random 128-bit, so knowing one is the capability; no command or entry in the answer. Family of `requests-peek` (decision 178). **DISPLAY ONLY:** it never grants a right and never feeds `reads`; the UI labels it "reported by mac-m2, not verified" next to the state.
- **`policy-read` (admin-signed, paged):** the fetch of `policy-read-from-target.md` section 1, extended to return the signed base and the retained signed ops (and `store-damaged`, `resetToken`). The only source of `reads` (2.3). Paged by cursor (the frame cap is from that document, not re-read in code).

## 4. Clocks

No clock orders anything after admission (2.2), so skew cannot make a restriction lose. Clocks matter for the window: `issuedAt` more than 120 s ahead of the target is `not-yet-valid`, `deferred` (`clockSkew.ts:10`, `policy.ts:452-457`); `now > notAfter` is `expired` (`policy.ts:459-461`). Warnings above 30 s with both clocks and the fix reuse `clockSkewProblem` (`clockSkew.ts:13,37,43,47`), fed by the target `now` in `op-status`. A sleeping restriction can be admitted up to its `notAfter` (30 days maximum): the recommended default window is 3 days to limit "applied late" (open question 6). Text: `mac-m2 did not apply the restriction (not-yet-valid): dated 14:40:12, mac-m2's clock reads 14:31:05. Fix the time sync of either machine (Linux: ..., Windows: ...); the op stays queued.`

## 5. Hard rules 3 and 4

Text (`threat-model.md:380-381`). Rule 3: "A peer request is executed only if it matches an allowlist entry for that peer, within its limits, after expansion of the aliases signed in the same policy body (decision 183: whole-token `<@name>` only, one pass; the caller never supplies expansion text): byte for byte for an exact entry, or, for a typed entry signed under rule 4 (decision 79, amendment to confirm by the user), with every fixed word equal and every value accepted by the whitelist of its type; no wildcard, no regex, no free command on the wire." Rule 4, first sentence: "A change that widens rights (policy, registrations, pair secrets) is applied only with a valid signature whose base version equals the current one (compare-and-set, decision 27)."

Protects: rule 3, the reviewed text and its alias expansion are one signed unit; rule 4, a widening applies only on the state the signer looked at, and replay or restore cannot widen (T-16, `threat-model.md:118`). Restrictions only narrow, so they need neither a base nor the state the signer saw; their risks are a restriction that fails open (a lost block, a lost update) and a lost restriction (restore).

**Proposed amendment, rule 4**, after the first sentence: "A restriction (removing an allow entry, adding a deny entry) is applied from a signed policy op bound to this target and valid in its window, with no base version; restrictions commute and are idempotent; a retained restriction is dropped only by a signed whole policy that names it with its digest, or by a signed reset; and a machine whose retained restrictions cannot be verified applies no policy." If unblock stays an op (open question 1) add: "an unblock names the blocks it lifts and loses to any block it did not name".

**Proposed amendment, rule 3**, after "same policy body": "; a deny entry signed in an op also carries its reviewed expansion and blocks a request that matches either that expansion or its current expansion, so a changed or removed alias never lifts a block; a removal signed in an op removes every entry whose expansion equals the removed one".

**T-16** (`threat-model.md:118`) weakened in the same step: "compare-and-set applies to whole policies; restrictions are idempotent and cannot widen; rollback of a restriction is detected by the id list of the apart state and the integrity rule; a restore of both store and state is the residual of T-174".

**New threats (PROPOSED T-ids; last in the register is T-171)**

| Id | Threat | Control |
|---|---|---|
| T-172 | Replay or reorder of ops | commutative and idempotent; covered ids from signed `reads`; window |
| T-173 | A whole policy resurrects a removed or blocked entry (stale or blind, or `reads` auto-filled) | restriction wins unless the policy names the op with its digest; client builds `reads` from a verified read only; review lists every lifted restriction |
| T-174 | Restored target loses retained ops; same-user editor deletes one | id list and sha256, integrity rule; a restore of both is the T-16 residual (`policy.ts:402-404`) |
| T-175 | An alias change or removal lifts a block, or a removal does not match an alias-form entry | `expanded` text matched both ways (2.2, 2.4) |
| T-176 | Op signature used as a policy or the reverse | separate domain, cross-verification tests both ways (decision 68, `_index.md:89`) |
| T-177 | Downgrade: an older build ignores retained restrictions | base under a third file name, schema marker, warning on path (c) (2.8, 6) |
| T-178 | Lost update: two processes write the op store | cross-process lock (2.7) and the unlisted-valid-op rule |
| T-179 | Flood or oversized store, deny cap | per-batch cap, soft and hard caps, deny list within 50; admin key needed to sign anything |
| T-180 | `op-status` misleading, clock rollback re-admits a dropped op, a sleeping op overrides a later re-allow | display only; narrowing only; `applied late` notice, default window 3 days |

## 6. Whole policy, fetch, and the path for sleeping or old targets (b, c)

Packages 1 and 2 of `policy-read-from-target.md` (cache and pending of decision 201 stay as built; fetch, `verifyFetchedBase`, one unlock). Additions:

- The fetch returns the retained ops; the admin folds them into the policy and fills `reads` (2.3, only from that answer). A target with no retained op needs no `reads` and no body version 6.
- Documents that arrive out of order: a whole policy with `baseVersion` ABOVE the target's version WAITS (kept in the inbox until its predecessor arrives or it expires: `documentApply.ts:176-186` returns `waiting`, `inboxLoop.ts:305-312` calls `keep(... 'waiting-predecessor')`); one with a LOWER base is refused `stale-base` and deleted. Path (c) uses this: a policy built on a copy ahead of the target (rare) waits; on a copy behind it is refused and the admin is told the target version.
- (c) Target asleep: offer "wake it now and read its policy" when the MAC is known (`machine wake`, decisions 62, 75, 97, option doc). If unreachable, or too old for `policy-read` (`peer-too-old`), send a whole policy through the inbox built on the LAST VERIFIED copy, with the warning ("built on version N read at T; mac-m2 refuses it with its version if it changed") and the choice [wake / send on the last verified copy / cancel], not a hidden flag. Compare-and-set keeps it safe (`policy.ts:462`).
- **Downgraded target holding retained restrictions (review 4 MED9):** it refuses everything until a whole policy is installed (2.8), and an older build installs it under `policy.json`, where nothing enforces the retained ops. The admin therefore folds every restriction it knows about (from the last read, else from its own outbox) INTO the policy (entries removed, blocks added) and the warning NAMES them: "mac-m2 held 3 restrictions (remove X, remove Y, block Z) that an older build cannot enforce; this policy includes them". If it knows none, it says so.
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
| Spec to change in the same step | Hard rules 3, 4; T-16; decisions 27, 54, 68 (mode switch archives the store), 201 (`_index.md:42,75,89,210`); `policy-read-from-target.md` section 7 question 2 and section 1; `command-aliases.md` section 6; `deny-list.md`; `app-module-parity` row 19 |

## 8. Scenarios

**1. Asleep target.** mac-m2 (recorded capable) asleep. User removes `systemctl restart nginx`: one passphrase, no read. Op `signed` -> `sent` (inbox) -> `waiting (asleep since 12:10)`. It wakes; the inbox loop admits it under the lock; the entry no longer matches. Next read: `Removed on mac-m2 as of 14:30`. Past `notAfter`: `expired`, "Sign it again".

**2. Old-build target.** The user blocks `rm -rf`. The direct attempt answers `unknown-kind` (`directDelivery.ts:133-134`) or `unverified` (`:61`); mac-m2 is offline and not known capable: nothing is sent. The admin says: "mac-m2 is not known to support increments. (1) Update it (`machine cli update` on mac-m2); this restriction stays signed here until 2026-12-30. (2) Send a whole policy with the block, built on your last verified copy (version 12, read 3 days ago); mac-m2 refuses it with its version if it changed. [1/2/cancel]". Nothing is queued as an op.

**3. Two admin machines.** yoga6 removes X, thinkcentre blocks Y, neither reading the other. Both ops are admitted in any order and apply. Each admin sees its own `applied` and the other's op in the next read. If yoga6 had unblocked Y (a+) concurrently with the block, the unblock loses: `lifted nothing: blocked by thinkcentre at 14:31; read the list and unblock again`.

**4. Replay.** The same op twice: `already applied`. An op named in a later policy's `reads` arrives again: ignored, `lifted`. Past `notAfter`: `refused: expired`.

**5. Restored target.** The backup predates `remove X`. If state and files were restored together, the restriction is gone (T-174 residual) until the admin reads (X shows allowed) and signs it again. If the state lists ops whose files are missing: every command refused naming them; recovery by a whole policy with `reads`, or `resets` when nothing can be listed.

**6. Whole policy signed after a remove, two removers.**
1. yoga6 signs r1 `remove X`, thinkcentre signs r2 `remove X`; both retained on mac-m2 (no dedup).
2. Admin reads (answer: base v56, `[r1, r2]`), builds v57 re-allowing X, `reads [r1]` only (it hid r2, or a client bug): applied, r1 dropped; r2 stays on top; X is NOT allowed; the status says "X not in force: removed by thinkcentre (r2), not read by this policy". The admin reads r2 and signs again with both.
3. A policy built before r1 arrived (`reads []`) that contains X: applies for its other entries; X stays removed; the status tells the admin what to redo.
4. A re-allow after seeing r1 and r2 names both with digests: X allowed, both `lifted by policy v58`.

**7. Own list.** `remove defaults X` (scope all) retained. A whole policy later gives Q an own list seeded from a stale copy that contains X: the retained remove still applies to Q's list (2.2.3); Q cannot run X. The policy status says "X removed from Q's own list by a retained restriction".

**8. Block with an alias, alias changed.** `put deny <@flow> worker`, `expanded` `node /opt/flow.js worker`. A whole policy later changes `flow`. Both forms stay blocked; the status says so.

**9. Retained op unverifiable (45 days later).** Only the inner signed op is stored and re-checked (signature, key id), so a 30-day-old envelope does not matter (`document.ts:195,412`). If a file is damaged or the key changed: every command refused, the message lists ids; recovery by `reads`, or `resets` if the state itself is corrupt.

**10. Caps.** 128 retained removes: `[warn]`. 1024: the next is `deferred: store-full`. Deny: base 40 blocks plus 10 retained puts is the limit; the 11th is `deferred: deny-list-full`. A whole policy that reads them (and keeps the blocks it wants within 50) clears the store.

**11. Concurrent writers.** The daemon admits r2 while `machine admin allow` installs a whole policy on the same machine: the second writer waits for the lock (`withFileLock`, 5 s then loud refusal naming the lock file). Either order leaves r2 effective or covered by that policy's `reads`; a stale state read can no longer erase r2 (rule of 2.5).

**12. Late restriction.** r1 (signed Monday, window 7 days) reaches a machine that slept until Thursday; yoga6 had re-allowed X in v58 on Wednesday after a read that never saw r1. r1 applies on top of v58: X removed; both admins see `applied late: overrides policy version 58`.

## 9. Rejected (moved out of v0.3, kept for the record)

| Item | Why |
|---|---|
| Allow increments (puts that widen) | User decision: allows stay whole policies with fetch |
| Clock last-writer-wins for allows, `(at, id)` tie rules | Same; clocks decide nothing in the kept design |
| Causal `saw` for allows, `supersedes` closure | Needed only to order concurrent widenings. Kept ONLY as `reads` (whole policy) and `saw` of `unblock` |
| Checkpoint op with `covers` | Compaction was its only job; replaced by "a whole policy that names retained restrictions with their digest drops them" |
| Strictness of limits among concurrent puts; own-list marker, generation keys, renew ops | No widening puts |
| Alias hash binding for allow entries | Allows are whole policies; for deny, `expanded` text instead (a hash cannot be expanded) |
| Per-key dedup of retained ops (v0.4) | Lost a restriction when `reads` named only one of two (review 4 HIGH2); every op is kept |
| Tombstone retention of 90 days | A time drop is a widening; retained restrictions end only by `reads` or `resets` |
| Target-signed reports | No push path exists (`carriers.md:19`); `op-status` is display only |
| "The CLI goes through the daemon" for the writer rule | False today (callers of `installPolicy`, 2.7); a file lock replaces it |

## 10. Costs and open decisions

### 10.1 Work packages (TDD, machine-core first, P-7)

| # | Package |
|---|---|
| 1 | Core: op body, sign/verify, strict parser, pure `foldRestrictions` (equivalence, own lists, deny `expanded`), `reads` (`{id, sha256, notAfter}`) and `resets` in the policy body (v6), `applyPolicy` handling; property tests (any order and duplicate give one state) |
| 2 | Target store: `policy-ops/`, state, integrity rule, unlisted-valid-op rule, third file name and `removeStalePolicyFile` loop, `policyFiles`/`existingPolicyFiles`, the `policy-store` lock in `installPolicy`, write order, admission log, mode-switch archive |
| 3 | Admission and delivery: kind in `DOCUMENT_KINDS` and the applier, reasons of 2.6, caps (deny within 50), direct and inbox paths |
| 4 | Frames: `op-status`; `policy-read` returns retained ops, `store-damaged`, `resetToken` (inside package 2 of the fetch design) |
| 5 | Admin: outbox, capability level, `admin allow --remove`/`block` emit ops, `buildReads` from a verified answer only, review diff against the folded state, path (c) choice and the downgrade warning, states on page and CLI, browser twin and extension summary (`browser-signer-extension.md` not read), spec rows |

Size: still 5 packages for (a), each larger than in v0.4 (package 2 now includes the lock change in `installPolicy`, which every existing writer inherits); plus the 5 of the fetch design (WP2-WP6 of `policy-read-from-target.md`). About 10 in total.

### 10.2 Open questions (one per line, recommendation after the dash)

1. Unblock widens (T-80, hard rule 4): op or whole policy? - whole policy: it removes `saw` and a second rule-4 clause.
2. Body version 6 for `reads`/`resets`: accept this document change? - yes; alternative is refusing whole policies while restrictions are retained, which blocks re-allowing.
3. Caps (128 warn, 1024 hard, deny within 50) and the deferral past them: accept? - yes.
4. A restriction to a target not known capable goes as a whole policy on the last verified copy: accept? - yes.
5. `remove` on defaults applies to own lists too (`scope: all` default): accept the change from today's "untouched and named"? - yes, it only narrows and is shown at signing.
6. Default op window 7 days or 3? - 3, because of "applied late".
7. Admin key rotation must first empty the store with a whole policy: accept until rotation is designed? - yes.
8. Is the whole feature worth building now? - see 10.3.

### 10.3 Honest assessment

Restrictions as ops buy exactly one thing over restrictions as whole policies with fetch: a restriction reaches a sleeping, capable target even if the target changed since the admin's last read, without a re-sign. The price after four reviews: a second document kind, a store with its own integrity, lock, schema marker, mode-switch and rotation rules, `reads` and `resets` in the policy body, and a status model, about 5 packages on top of the fetch design's 5. A whole-policy restriction needs none of it: it is a normal edit built on a fetch, refused `stale-base` if the target moved (the admin is told its version), or sent on the last verified copy with the warning of path (c). I recommend building the fetch design (packages 1 and 2) and path (c) FIRST, and keeping this document as the candidate for restrictions if "Not delivered" for restrictions on sleeping targets is observed in use. This is a judgment, not a measurement.

## 11. Review answers

### Review 4 (v0.4 to v0.5)

| # | Finding | Answer |
|---|---|---|
| CRIT1 | Lost update on the op store; no lock; callers in separate processes | Confirmed (`network.ts:517-545` no lock; callers `adminAllow.ts:299`, `adminBlock.ts:149`, `cliNetwork.ts:735`, `policyLocal.ts:432,515,576`, `documentApply.ts:76`). Fixed (2.7, 2.5): `withFileLock` (`fsutil.ts:80`) around every writer; unlisted valid op file counts as admitted unless covered |
| HIGH2 | Dedup keeps only an id; `reads [r1]` re-allows X while r2 stays unread | Confirmed. Fixed (2.2.6, 2.5): no dedup; each op retained; X stays removed while r2 remains; scenario 6 |
| HIGH3 | Remove is per list, effective list can be an own list | Confirmed (`policy.ts:580-583`). Fixed (2.2.3, scenario 7): `scope: all` default applies to own lists; reviewer-visible at signing; open question 5 |
| HIGH4 | Recovery depends on the damaged state; `readJsonObject` throws | Confirmed (`network.ts:66-78`). Fixed (2.3, 2.5): own reader returning `store-damaged`, files listed, signed `resets` token, archive not delete |
| HIGH5 | Deny cap 50 vs 1024 ops; reads without folding = silent unblock | Confirmed (`policy.ts:75`). Fixed (2.5, 2.3): retained puts within 50 with the base, `deferred: deny-list-full`; the review lists every lifted block |
| HIGH6 | `reads` un-attested; covered window not computable | Partly disputed: the target cannot attest a client read, cryptographically nothing prevents a modified client that holds the admin key. Fixed what can be: `{id, sha256, notAfter}` (window computable), client builds `reads` only from a verified `policy-read` answer, review diff. Stated as not enforceable by the target (2.3) |
| MED7 | Install/drop ordering and crash at the marker step | Fixed (2.7, 2.8): order defined; dropping derived from signed `reads`; marker written before the op file; a failed `unlink` leaves the op unacknowledged |
| MED8 | File name: `policy-deny.json` chosen when blocks exist; two names in `removeStalePolicyFile` | Confirmed (`network.ts:538-540,547-554`). Fixed (2.8): third name, loop, loader reads three |
| MED9 | Downgrade + path (c) is fail-open for retained restrictions | Fixed (6): fold known restrictions into the policy and name them in the warning. Cannot be verified against an older build here |
| MED10 | Mode switch and key rotation | Confirmed (`policyMode.ts:25-36`). Fixed by decision (2.9): per-line store archived at the switch; rotation empties the store first; rotation remains undesigned (open) |
| MED11 | Remove key by text as signed does not match an alias-form allow | Fixed (2.2.2, 2.4): removal by equivalence of text or expansion; `still allowed by` for non-equivalent matches |
| MED12 | Covered list uncapped; clock rollback; sleeping op overrides a later re-allow | Fixed (2.5, 3.1, 4): covered capped at 4096 with `until`; rollback is narrowing only (T-180); `applied late` notice; default window 3 days |
| INFO1 | waiting-predecessor exists for whole policies | Confirmed (`documentApply.ts:176-186`, `inboxLoop.ts:305-312`). Described (6) |
| INFO2 | `op-status` unsigned = display only | Stated in 3.2 and the UI label |

### Earlier reviews

Reviews 1 to 3 (v0.2 to v0.4) concerned allow increments, alias binding, limits, own lists, counters, checkpoints, clocks, the 30-day envelope, deferred reasons and the downgrade marker; the allow-side designs are in section 9. The restriction-relevant answers are folded into 2.4 to 2.8: inner signed op stored (`document.ts:195,412`; `network.ts:539`), `expanded` text for deny (`policy.ts:617-625,642-654`), reasons table, schema marker (`network.ts:535-541`).

## Not verified

No code or tests run. Read this pass: `network.ts` 485-560, 575-612 and `readJsonObject` 66-78; `fsutil.ts` 77-102 (`withFileLock`); `documentApply.ts` 170-190; `inboxLoop.ts` 236-320; `policyMode.ts` 15-42; `policy.ts` 355-660; `document.ts` 24-38, 190-198, 400-445; `directDelivery.ts` 56-64, 126-136; `carriers.md` rows and lines 15-30, 60-72; `clockSkew.ts`; `command-aliases.md`. Not verified: whether the daemon and the CLI contend on the same files in practice (the lock is added regardless); how an older build behaves with no policy file beyond `network.ts:603-609` and `policyMode.ts:19-22`; relay behavior for an unknown kind; whether `hello` carries the build; whether `withFileLock` timeouts are acceptable inside the inbox loop; load cost of 1024 signatures; the frame cap and paging (from `policy-read-from-target.md`); webcrypto twin; `browser-signer-extension.md`; the exact review-4 text (known only through the coordinator's summary); `policyEdit.ts` `peersWithOwnList` semantics beyond its field comment (`policyEdit.ts:68-69`).
