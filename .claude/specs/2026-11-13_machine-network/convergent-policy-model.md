# Convergent policy model: last write per command, by timestamp

**Status:** DRAFT v0.1, MACH-234, 2026-12-24. Spec and property tests only, NO production code. Supersedes the "clock last-writer-wins rejected" line of D-192-1 for this point only (D-192-3). Not approved as text by the user. Executable reference and properties: `packages/machine-core/src/convergentPolicyModel.test.ts` (18 tests green, red first with an arrival-order implementation).
**Related:** `policy-deltas-candidate.md` (built restriction ops, `reads`, `covered`, store), `threat-model.md` hard rules 3, 4, `carriers.md`.

## 1. Premises (stated by the user, not open)

- P1. The machines of the network are trusted: an admin machine does not cheat with its own clock.
- P2. Clocks are reliable: skew stays within the bound of section 7 (a wrong clock is a fault to fix, not an adversary the model resists).
- P3. No read before signing: an increment is signed from what the admin typed; isolated increments, not one document built on the current state.

Section 7 lists what follows from them when they break (consequences, not objections).

## 2. Model in 8 lines

1. A **write** = `{key, kind, at, wid, payload}`: `key` = (list, shell, canonical text), `kind` = `put` or `remove`, `at` = signed timestamp (seconds), `wid` = id of the document that signed it, `payload` = limits, entry expiry.
2. Effective state of a key = the **greatest write** under the total order `(at, restriction first, wid)`; `remove` is a write (a tombstone), not an absence.
3. Merge = per-key maximum: commutative, associative, idempotent. Any arrival order and any duplicate give one state (proved by the property tests over every permutation up to 7 documents plus seeded sampling).
4. A later `remove` beats an earlier `put` whatever arrives first (no resurrection by construction); a later `put` beats an earlier `remove` (re-add works).
5. Ties on `at`: `remove` wins (the restriction rule of today), then the greater `wid`. `adminKeyId` is not in the order: one admin key on every machine (decision 177), it would never differ.
6. A remove is remembered for `R = 31 days`, then dropped; puts older than `now - R` never change anything (section 6). Memory is bounded.
7. Admission only checks the document (signature, target, window, `at` at most 120 s ahead); it never reads the store to decide: the same write is admitted or refused the same way on any machine at the same time.
8. A whole policy of the new body version is a batch of explicit writes; absence says nothing. The legacy whole policy stays a base layer older than every write.

## 3. Operations

| Operation | Write | Notes |
|---|---|---|
| Allow | `put` | `at` = `issuedAt`; limits and entry expiry in `payload` |
| Renew, change limits | `put` | newer `at` replaces the entry; the call-counter key is unchanged (`entryKey`, `policy.ts:485`) |
| Remove | `remove` | today's op (`policy-deltas-candidate.md` 2.1) is already this, with `at = issuedAt` |
| Block, unblock | `put` / `remove` on the deny register of the same key | deny is evaluated first, whatever the timestamps (allow and deny are two registers); unblock as an op is open question Q1 |
| Alias set or remove | NOT in the model | see below |

**Aliases (not cheap, not included).** An entry's key is its expansion; an alias edit changes the key of existing entries under them, and last-write-wins over a key that moves does not commute unless the expansion is frozen at signing (what `expanded` does for deny). v1: op entries are alias-free (`expanded` only); the alias table stays a whole legacy policy under compare-and-set. Not verified in code.

**Key and equivalence.** Key = (list, shell, `expanded`). Removal today matches by text or by expansion (`policy-deltas-candidate.md` 2.2.2); in the model a removal names the key it removes, evaluated by the signer, so the fold needs no alias table and stays order independent. A typed entry that still matches the command is reported `still allowed by <entry>` as today.

## 4. Whole policies and the built restriction ops

- **New-version whole policy** (body version 7, to build): a batch of writes, each with its own `at`. A write copied from a held copy keeps its original `at` and `wid` (idempotent). A new write is stamped `issuedAt`. No implicit remove for an absent key (the rejected variant S1, tested: it resurrects an unread remove and destroys an unread allow).
- **Without a read (P3) a whole policy can re-allow a command removed earlier by an increment the signer never saw**: the later `at` wins. That is the premise, not a bug; it replaces today's "restriction wins unless read".
- **`reads`, `covered`, `baseVersion`** are not needed for command entries: duplicates are idempotent, order is the timestamp. `reads`/`resets` as built stay valid for legacy whole policies and the reset path; whether to remove them from the model later is a separate step.
- **Legacy whole policy (version 6 or older):** a base layer, replaced by the higher `version`; every write beats it. So a built remove still wins over any legacy policy, exactly as today (tested with two bases). No change to what is built; the only rule that changes is for the new body version: a newer put beats an older remove (the purpose).
- **Built restriction ops stay compatible** if `at = issuedAt`, ties go to the restriction, and `covered`/`id-conflict` stay for ids. What changes: a retained remove stops being permanent (it is dropped after `R` unless the legacy base still holds the key, tested).
- **`reads`/`covered` interplay:** `covered` (ids a policy dropped) has no job for command keys; kept for the legacy path.

**Removal while writes exist (MACH-381, built).** A whole policy is the base layer and every retained put is applied on top: omitting a command does not remove it. `machine admin allow --remove`:

| Case | Behaviour |
|---|---|
| By text | restriction op, as before |
| `--index`, command alias (`<@name>`), target takes writes | target read, then ONE restriction op (`scope: list`) for the entries named; never a whole policy. At most 32 entries per run |
| `--out`, target takes writes | refused before signing, names the removal by text |
| This machine is the target and a retained put would keep a removed entry | refused before signing, names the removal by text from another admin machine (which signs an op) |
| Target unreachable, writes unknown | whole policy on the copy, with a `[warn]` that signed allows are not removed by it |

A read of a target does not list written commands, so they have no `--index`.

**The other signers of a whole policy (MACH-382, built).** Default list only (writes are on it alone).

Which entries the writes keep is told by the target: its `policy-read` (v 1) answer carries `keptByWrites`, places in `document.body.defaults`. Sent only when the frame asks
(`wantKept`, outside the signed body): an older target ignores the request, an older reader never gets the field. Neither signer sends a restriction: the kept entries are
refused, and the removal by text (`admin allow --remove`) releases them, after which a whole policy may drop them.

| Path | Behaviour |
|---|---|
| Allowed page, delete an entry the target reports kept | refused before the policy is signed, naming `admin allow --remove` by text |
| Allowed page, delete; this machine is the target | same, computed locally; to run on another admin machine |
| Allowed page, delete; target does not report (older build, unreadable write store) or signed on the copy | signed, with a note after signing naming the removal by text |
| `admin sign-policy`, draft drops entries (against the copy on record) | the target is read between the passphrase and the signature; a dropped entry it reports kept refuses the draft. Applies to `--out` and `--no-distribute` |
| Same, target unreachable or not reporting | signed, with a `[warn]` naming the removals by text |
| `admin sign-policy` for this machine, a retained put keeps a dropped entry | refused before the signature |
| `admin cmd-alias rm` | removes no entry (a used alias is refused). On a target that takes writes the refusal names `sign-policy` as the way to drop an entry removed by restriction |

Not covered:
- A change of lifetime or limits (page, `sign-policy`) on a written command does not apply: the write wins.
- `sign-policy` reads the target only when the draft drops an entry of the copy on record: with no copy, or a drop the copy does not show, nothing is checked.

## 5. Limits, renewals, expiry

- Limits and an entry's own expiry are payload of the winning write: widening limits is a newer `put` and wins by time, not by strictness. Two concurrent puts with different limits: the later wins (earlier designs kept the stricter; not kept, simpler, Q2).
- An expired winner is not allowed and does NOT revive an older write (tested). Expiry is not a remove and needs no tombstone.
- Remove then re-add with the same limits resumes the old call counter (existing behavior, `entryKey`).
- Admission window (`notBefore`/`notAfter`, at most 30 days) is a delivery bound; entry expiry is a use bound. Different clocks of purpose.

## 6. Tombstones: how long, and why it is safe

- Any document is admitted only while `now <= notAfter` and `notAfter - issuedAt <= WMAX = 30 days` (the maximum signed window, `document.ts:195`; a policy window is signer-chosen today, `policyEdit.ts:357`: the cap must be enforced for policies too, not verified).
- So a `put` signed at `at` is admissible only until `at + WMAX`. A `remove` with `at = T` can be forgotten once `now > T + R`, `R = WMAX + 5 min` (skew and margin = **31 days**): no `put` older than `T` can still arrive.
- Rule that makes this state independent: a `put` with `at < now - R` never changes the state (reported `older-than-horizon`); a `remove` is always merged. Dropping a remove then changes nothing observable.
- Exception: while the legacy base layer still lists the key, the remove stays (else the base entry shows again). It ends when a newer legacy base drops the key. Bounded by the number of removed keys of the base.
- Bound: at most the removes of the last 31 days (cap = `store-full` cap of `policy-deltas-candidate.md`, never evicted); winners (puts) are never forgotten.
- Corrects `policy-deltas-candidate.md` section 9 ("tombstone retention of 90 days: a time drop is a widening"): here the drop is not a widening because nothing it restricts can still be admitted; a long-lived put re-sent after the window must be re-signed (new `at`), which is a deliberate write.

## 7. What the model relies on, and what breaks it

**Relies on.** (a) P1-P3. (b) Admin-versus-target skew at most 120 s (the existing allowance, `clockSkew.ts:10`; the 30 s warning of `clockSkewProblem` stays). (c) Admin-versus-admin skew bounded by the same figure. (d) Target clock monotonic enough that `now` never jumps by days. (e) Ids never reused with other content (`id-conflict`: outside convergence, order dependent for two contents under one id; random 128-bit ids, the tool never reuses).

**Convergence does not depend on clock accuracy** (tested with ties, skewed and far-future dated writes: same state in every order); only WHICH write wins does.

| Fault | Concrete consequence | Control |
|---|---|---|
| Admin clock fast by up to 120 s | its write wins over a genuinely later write of another machine for that long (tested); the loser is told: admission reports `shadowed: <key>` | `clockSkewProblem` warning; fix the clock |
| Admin clock fast by more than 120 s | refused `clock-ahead` (today it is deferred as not-yet-valid; the model must refuse, else a write dated 29 days ahead is a time bomb that beats every legit write until then) | admission rule; tested |
| Admin clock slow | its re-add stamped before an existing remove stays removed (tested); `op-status` says `shadowed` | same |
| Stolen admin key | same power as today (any whole policy). New: it can overwrite later legit writes by stamping `now + 120 s`, and the legit admin must write again (tug of war until key rotation, not designed) | out of the model: key rotation, hard rule 4 |
| Target clock rolled back | tombstones live longer (harmless); expired documents become valid again inside their window, but their removes are still retained, so no resurrection | none needed |
| Target clock jumped forward more than `R` then back (NTP spoof, owner with root) | removes forgotten, old puts valid again within their window: resurrection possible | NOT closed; residual, same class as T-174 (P-5 scope); a monotone high-water mark does not help against a real forward jump |
| Store rolled back or restored | winners and tombstones lost; replaying every document within its window rebuilds the exact state (tested); if the relay copy of a remove was acknowledged and deleted, only its put replays: the key is allowed again (tested). The mirror (`gen`, `highestSeen`) detects it (`store-rolled-back`); the model cannot repair it | existing integrity rule; a signed reset or a re-signed remove |
| Document refused (expired, `clock-ahead`) or never delivered | not in the set; the model is convergent over the set of ADMITTED documents (tested) | `op-status`, `expired` row |

**Asleep target.** Ops queued at the relay are admitted on wake within their window; those that expired are lost (default op window 3 days: the admin sees `expired`). No ordering is needed; a whole policy that arrived first changes nothing for newer removes (tested).
**Old-build target.** Unchanged: capability gate, whole policy fallback (`policy-deltas-candidate.md` 7). A new-version body is refused by an old build (fail closed).
**Two admin machines.** Both converge; inversions inside the skew bound are possible and reported with `shadowed`.
**Carriers, any order, duplicates.** Exactly the tested property; the shared handled set only avoids work.

## 8. What the signing-time review can still check, and what moves

| Still at signing (item alone, no read) | Moves to the target (state dependent) |
|---|---|
| Shape, size, alias-free text, `expanded` validity, deny list item count, window and skew against the admin's own clock | Whether the write wins: later write present, `shadowed`, `older-than-horizon` |
| `still allowed by` only when a held copy exists (display, not authority) | Folded deny cap (50), key cap, overlap of a new allow with an existing block (DL-8) |
| An allow that can never run, from the item alone (DL-7 partly) | The resulting effective list: shown by `op-status` and `machine allowed`, "reported by the machine, not verified" |

Consequence of P3: the signer no longer reviews the resulting list; an allow typed in error is visible only after the fact. Accepted by the premise.

## 9. Hard rules: proposed amendment

**Rule 4** (`threat-model.md:381`), replace the first sentence by:
"A change that widens rights (policy, registrations, pair secrets) is applied only with a valid signature. For the entries of a command list, a signed write (allow, remove, block, unblock, renewal) is applied by last write per key, ordered by its signed timestamp, then restriction first, then document id; the timestamp may not be more than 120 seconds ahead of the clock of the target and the document must be inside its signed window (at most 30 days); the target keeps the winning write of every key and every remove for at least 31 days, so a later write beats an earlier one whatever the order of arrival and a replayed or restored older document cannot override a newer one. Every other widening (registrations, pair secrets, alias table, legacy whole policies, local mode) stays under the signature and the base version (compare-and-set, decision 27)."
Rule 4 also needs: "A machine whose retained writes cannot be verified applies no policy" (already proposed in `policy-deltas-candidate.md` 5; kept).

**Rule 3**: unchanged for allow writes (alias-free: byte for byte). The deny sentence proposed in `policy-deltas-candidate.md` 5 stays.

**Also amended in the same step:** T-16 (compare-and-set applies to the legacy path; replay is bounded by the window, the horizon and the floor), decision 27 (scope), decision 54, `policy-deltas-candidate.md` sections 2.3 and 9, `policy-read-from-target.md` (fetch no longer a safety need for increments; kept for display). New threat rows to allocate: future-dated or backdated write (section 7), forward clock jump past `R`, tug of war after key theft.

## 10. Costs and risks (honest)

| Benefits | Costs | Risks |
|---|---|---|
| No stale-base for any command write; no read; offline and two admins work; order never matters; duplicates free | New body version and `at`/`wid` on writes; the target keeps writes per key (store schema change); `reads`/`covered` become dead weight for commands; timestamps in review and audit | Silent override within skew (reported, not prevented); P3 means an unseen remove can be re-allowed by a later write; forward clock jump residual; alias table split out (two mechanisms); admission stops deferring future dates |

Reverses part of the built hybrid (D-192-1: allow increments, clock LWW rejected): allows become increments. Built code mostly stays (ops, store, frames). Not a small step: new write kind, new body version, store fold change.

## 11. Decisions on the product questions (user's side, relayed 2026-12-24)

- Q1 Unblock is an increment like the others: decided.
- Q2 Concurrent puts with different limits: the later write wins, same rule for every field of the entry, no special case: decided.
- Q3 Retention R = 31 days and window WMAX = 30 days: accepted.
- Q4 Alias edits stay whole policies for now (reversible).
- Q5 No extra notification: `shadowed` shows in the next op-status read and in the Requests row, in plain words.

## 12. Not verified

No production code read or run beyond the cited lines (`policy-deltas-candidate.md`, which cites them). The reference model is an executable statement of this text, not of the real store; it does not model signatures, the mirror beyond a counter, hard links, or the 64 KiB document budget. Not checked: that policy windows are capped at 30 days today; the size cost of `at`/`wid` per entry against `checkPolicySize`; behavior of old builds on the new body version (fail-closed inferred from body version 6); interaction with the typed-entry matcher and DL-7/DL-8 on a folded state; the carriers handled-id set under the new kind; whether the page, browser twin and extension can stamp `at`. Convergence is proved only on generated small scenarios (3 keys, at most 11 documents), not for all inputs.

## 13. Op body for allows (MACH-237, built in `policyOp.ts` and its webcrypto twin; not wired to store, daemon, page or signer extension)

- **Format.** `policy-op` body `v: 2` carries allow writes; the domain stays `machine/policy-op/v1`. The builder picks `v: 2` only when an item widens (put outside deny, remove on deny), else `v: 1` unchanged (lowest-format rule). `v: 2` needs at least one widening item.
- **Items.** `put` on `defaults` / `peers.<uuid>` = allow, with optional `limits` and `input` validated by the same reader as a policy entry (`assertEntries`); `remove` = remove (with `scope` as before); on `deny`: `put` = block, `remove` = unblock. No `limits`/`input` on a remove or on `deny`.
- **Write.** `at` = `issuedAt`, `wid` = `id`: no byte added. Key = list, shell, `expanded` (`policyOpWrites`, `opItemKey`). `scope: all` reach is not carried by the write.
- **Aliases.** An allow or unblock whose text holds `<@` is refused at build and at assert, naming the fix (Q4).
- **Admission.** `checkPolicyOpAdmission` calls the fold's `checkAdmission` (window <= 30 days, 120 s skew) and also refuses `notBefore` more than 120 s ahead. Constants come from `convergentFold.ts`.
- **Old builds.** An old build refuses `v: 2` at `r.v !== 1` (`unsupported format 2`, update hint): checked once against the HEAD source. `POLICY_OP_LEVEL` stays 1, so the capability probe cannot tell a `v: 2` reader from an old one: open point for the sender.
- **Fail closed here.** `assertPolicyOpBody`, `signPolicyOp` and `verifyPolicyOp` refuse `v: 2` unless `allowWrites` / `acceptWrites` is set, so the restriction store and the signer extension cannot take an allow by accident.
