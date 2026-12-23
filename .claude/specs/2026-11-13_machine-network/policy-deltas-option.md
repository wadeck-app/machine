# Policy deltas (signed changes instead of a whole policy on a base): option under review

**Status:** option under review v0.2, 2026-12-23 (v0.1 challenged by a blind review, see "Reviewer findings"). Nothing built, nothing decided. Compared with `policy-read-from-target.md` (fetch-before-sign, proposed, MACH-174). Written to be challenged: it does not advocate.
**Idea (user):** "inventory deltas instead of constraining ourselves": the admin signs "add this command" / "remove that one"; the target applies it without needing the exact current version.

Terms used once: **compare-and-set** (decision 27) = the target applies a signed policy only if the version it was edited from equals its current version. **Rollback guard** (T-16) = the target remembers the highest version it ever applied and refuses any document not above it. **Checkpoint** = a whole signed policy that replaces the accumulated deltas. **Counter** = a per-target number that only grows.

## 1. The claim

| Problem today | What deltas promise |
|---|---|
| Stale base: the admin edits version 4 while the target is at 55 (record poisoned, `policy-read-from-target.md` section 0) | No base to be wrong about: the op does not name a version |
| Offline target: fetch-before-sign refuses before the passphrase (its open question 2) | Sign now, queue by inbox or carrier (decision 191), apply on arrival, no rebuild |
| Several admin machines (P-6, no master): the second signer is refused `stale-base` and must re-sign | Both ops apply, whatever the arrival order |
| Sequential approvals (set cards, one Allow after the other) | Each approval is its own op; no re-fetch, no second passphrase after a stale-base |

Side promise: the admin machine needs no base record, so the bug class "a signed-but-undelivered record becomes the base" disappears. Decision 201(a) (built, MACH-174 package 1) already removes it for whole documents: a signed policy is `pending` and never a base until the target acknowledged it. That weakens this advantage.

## 2. Evidence: what exists, what does not

Exists (looks like deltas, but is not):

| Item | Where | Why it is not a delta |
|---|---|---|
| The edit vocabulary is already typed ops: `PolicyChange` (allow, renew, remove), `DenyChange` (block, unblock), `CommandAliasChange` (set, remove), `EntryRef` | `policyEdit.ts:35`, `:452`, `:638`, `:745` | They run on the ADMIN machine against a base and produce a whole body (`nextPolicyBody` `:256`, `nextPolicyBodyMany` `:412`). The fold is on the signing side; a delta design moves it to the target |
| Batch "allow-set": one version, base+1, "a refused entry anywhere signs nothing" | `allow-set-request.md:202`, `nextPolicyBodyMany` | A batch folded by the admin. The set itself grants nothing (T-99) |
| Revocations: grow-only set merged by union, entries `{uuid, serial}`, nothing removed, digest compared at handshake | decisions 27, 43; `revocation.ts:11-27`, cap `:9` (4096) | The one working order-free structure. It works because it is monotone: a lifted revocation does not exist (re-registration at a higher serial is a new identity). Policy needs removal, so it is not monotone |
| Actions that only restrict need no signature (cut one pair, lockdown) | decision 25, hard rule 4 (`threat-model.md:381`) | No code found for either (search of `packages`). The only unsigned restrictions in code are per held request (`deny`, `request-deny`, `deny-set`); none changes a policy in force |
| `policy-deny.json` next to `policy.json` | `policyMode.ts:30`, `network.ts:535-541`, `:604-609` | NOT a delta store: the SAME whole signed policy under another file name so an old build fails closed (`deny-list.md` Q1). The loader keeps the higher version of the two |
| Entry generation `limits.renewals`: "how many times the owner renewed this entry", part of the key of the CALL COUNTER, written only by a renewal (`policy.ts:35`, `entryKey` `:485-491`) | `policyEdit.ts:35-40` (renew replaces the entry of the same shell and text) | It names an incarnation of a call counter, not of a removal. Remove then re-add with the same limits gives the same key, so the old counter resumes (comment above `entryKey`: "while they stay the same the counter survives new policy versions"). It does NOT bound tombstones |
| Entry identity = hash of shell + text + limits | `entryKey` `policy.ts:485` | Changing the limits changes the key: "remove X" and "renew X" are different keys. Inside one list shell + text is unique (renew "replaces the entry of the same shell and text") |
| Removal by position (`index`, 1-based) | `EntryRef.index` `policyEdit.ts:453`, `DenyChange` unblock `:646` | Base-dependent; every `--index` path would change |
| Apply window: `notBefore`/`notAfter`, default 7 days, the signer may choose another (`ctx.windowSeconds`) | `policyEdit.ts:32, 357`; refused `expired` after `notAfter` `policy.ts:459-461` | Bounds how long a policy document can be APPLIED. The only expiry a replay set could lean on |

Does NOT exist: a delta document kind or signature domain, a per-target op counter, an applied-op log on the target, a tombstone store, a checkpoint with a watermark, any target state that is not one signed body (`policy-state.json` holds only `version` and `highestSeen`, `network.ts:494-541`), any rule that lets a widening apply on a state the signer did not see (hard rule 4 says the opposite).

Verified gap that matters for any log or checkpoint: policy LOAD does not cross-check the file version against `policy-state.json`. `loadNetwork` never reads the state (`readPolicyState` is called only by `installPolicy` `network.ts:520`, `activePolicyState` `:510` and local edits); `loadPolicy` (`:604-609`) verifies the signature and the body only. Today the rollback guard works at INSTALL only; a same-user process that drops an older genuine signed file in place is not caught at load (not tested here). A log design would need a check at load.

## 3. Threat-model comparison

Columns: **today** (whole document + compare-and-set), **fetch** (fetch-before-sign, same documents), **delta** (pure deltas, variant A below).

| Case | Today | Fetch | Deltas |
|---|---|---|---|
| Replay of an old signed document | `version <= highestSeen` refused (`policy.ts:469`) | same | Needs one of: (1) a counter, or (2) a set of applied op ids kept until each op's `notAfter` (+ skew), refused `expired` after (`policy.ts:459` applies the same rule to ops). (2) is sound if the set is stored apart like `highestSeen` (a restore must not empty it) and if signers do not choose very long windows. The 2048-id forgetting of T-158 is the CARRIER cap, not a limit of this set. So a counter is NOT mandatory; it is the cheaper way to bound the set |
| Reordering (allow-then-block vs block-then-allow) | Impossible: one linear chain | same | Real for ops on the SAME entry. Order = arrival (no admin saw it), `issuedAt` (clock skew, decision 88), or a tie rule (restrict wins). Ops on different entries commute |
| Op applied on a state the signer never saw | Refused `stale-base` naming both versions (`policy.ts:462`) | Refused at the real state; base shown in the review | Accepted by design (or refused loudly in variant E). Add of an existing entry: no-op. Remove of an absent one: must still be said (P-2) |
| Rollback protection (T-16, decision 27) | `highestSeen` kept apart from the store | same, plus restored target detected before the passphrase (check 9) | A counter or id set kept the same way stops replay. A restored target that lost applied ops cannot rebuild them from the counter: refused as "already seen" while the state differs, unless the log is itself verifiable |
| Op signed for target A used on B | `body.target`, `wrong-target` (`policy.ts:448`) | same | Same binding in the op body. No new risk |
| Expiry, offline life | Policy apply window 7 days by default (`policyEdit.ts:32`); inbox and carriers keep a document at most 30 days (`document.ts:35-37, 195`, `carriers.md:51`) | same | The 30 days are the transport cap, the apply window is the real life: a policy or op queued longer than its `notAfter` is refused `expired` on arrival (loud). With a long `windowSeconds` an op can be applied up to 30 days later after the owner changed their mind. An expired op inside a counter sequence is a gap: block what follows or lose it |
| Compromised or old store (carrier, inbox, `carry.json`) | Worst case one refused old document (T-158) | same | Worst case a replay of every op still inside its window and above the counter, in any order, and a withheld op. A target can end in a union of subsets no admin reviewed |
| Tombstones, ids | not needed | not needed | Pure ops (A): a tombstone per removed entry, kept at least until the last op that could re-add it expires. With a monotone counter and per-entry compare-and-set (E): not needed for replay |
| "What is in force" for audit, `machine allowed`, requests-list | One signed document, re-verified at every load (`network.ts:585-598`); audit = version | same, plus read by the admin (T-169) | No single signed document. In force = checkpoint + ops above it, in a defined order. A same-user process deleting one op from the middle of the log is undetectable unless each op signs the hash of the previous one (a base again) |
| Target proves its list to the admin and to peers | Admin: `policy-read` returns the signed body. Peers: no proof today; rows are the target's own `authorize` display data (T-83) | same | Admin: log + checkpoint recomputed. Peers unchanged. The target cannot sign a checkpoint as admin (hard rule 4); a target-signed one is attestation only |
| Widening vs restricting (hard rule 4) | Both need the signature of the mode | same | Widening: signature plus an amendment of hard rule 4 ("applied only with a base version equal to the current one"). Restricting: decision 25 allows no signature, but DL-11 (`deny-list.md`) already refused an unsigned persistent deny (a file any local process can delete is an unsigned widening, P-5). Only signed or non-persistent restrictions are safe |

State-dependent ops that cannot be deltas: seeding an own peer list from the current defaults (`policy allow --peer`, decision 68); changing an alias text (every entry using `<@name>` changes meaning, `command-aliases.md`); renew (resets the counter of the CURRENT entry).

## 4. Options

All delta options share: new document kind and signature domain per mode, op body bound to the target uuid and `notAfter`, loader that folds.

| Option | Mechanism | Guarantees | Breaks | Verdict |
|---|---|---|---|---|
| **A. Pure idempotent ops** | ops keyed by entry id, applied-id set until `notAfter`, tombstones | Offline queueing, any number of signers, bounded set (section 3) | Same-entry reorder, union state never reviewed whole, tombstones, no signed whole | Rejected: weakest review and proof |
| **B. Strict per-target sequence** (n applies after n-1) | gapless counter | Replay and reorder solved; small payload | It IS compare-and-set on a counter: a stale or concurrent signer is still refused, an offline queue still needs the counter. None of the four problems | Rejected: wire size only |
| **F. Monotone gap-tolerant counter** (apply if seq > highest seen) | one counter per target, raised on each apply | Replay solved (a seen number never applies again) AND offline queueing without a base | THE real trade-off: every op below the new highest is lost for good, silently unless reported (a slow carrier delivering 7 after 9 loses 7), and order across signers is whatever number each picked. Two admin machines picking the same next number: one op lost. Needs the signer to learn the counter, i.e. a read, or per-signer ranges | Not usable alone: loss of an op is a silent no-right-change at best, a never-applied "remove" at worst. Component of E |
| **C. Gap-tolerant sequence per signer machine + checkpoints** | vector counter on the target, admin-signed whole checkpoint with a `foldedThrough` watermark | Offline, concurrent signers, bounded log | Signer id is a claim: every admin machine holds the same key (P-6, decision 177); a restored admin backup reuses numbers. A checkpoint is admin-signed, so some admin must know the folded state: a read from the target (fetch-before-sign, less often). Same-entry conflicts need a tie rule | Not recommended |
| **D. Add-only ops, whole documents for the rest** | `foldedThrough` watermark on whole documents | Offline queueing of the common action (allow); replay window closed by the next whole document | A whole document built without a landed op is refused (stale, loud); removal, block, alias, renew stay on fetch. Amends hard rule 4, second document kind | Smallest delta variant; only if offline Allow is the actual pain |
| **E. Per-entry compare-and-set + monotone counter** | op valid only if the entry (shell + text, in its list) is absent for add, present for remove, key unchanged for renew; plus F's counter | Ops on different entries commute; same-entry conflicts are refused loudly (the signer sees "X now has limits L"); replay stopped by the counter; no tombstones needed (the precondition reads the state, the counter blocks replays) | Still F's loss: an op behind the counter is dropped, so a queue delivered out of order loses ops unless the target reports each one loudly to the signer (no channel for that today besides the inbox ack, T-162, outcome `refused` is never acked by design). Still no single signed document: the folded body matches no signature, so the loader (`network.ts:585`) needs base + ops verified at every load. The signing review still cannot show the whole result (DL-7, DL-8, size cap, alias interaction move to the target). State-dependent ops stay whole documents: two mechanisms | Kept as the strongest delta candidate, NOT recommended now. Cost, UNVERIFIED estimate: target loader, state file, op document kind, webcrypto twin, carrier rules, spec rewrite; about 2 to 3 times fetch-before-sign |

Two admin machines signing at once: A and B let both land (conflicts by tie rule); C and D too, with the checkpoint risk (a checkpoint signed from one admin's view may contradict the target's fold: refused loudly, stale-base by another name). E refuses the same-entry conflict loudly and lets different entries both land. F loses one op when both pick the same number.

## 5. Migration cost

| Area | Deltas | Fetch-before-sign |
|---|---|---|
| Wire and documents | New document kind and domain per mode (admin and `policy-local/v1`), op body, checkpoint with watermark, ack outcomes (T-162), per-kind inbox and carrier rules (T-125, T-158) | One read-only frame, no document change |
| Target storage | Op log or set, counter, checkpoint file, loader that folds and verifies (`network.ts:580-609`) plus the missing load-time cross-check (section 2), `policyFingerprint`, state files | None |
| Machines to update | Every receiving target, every admin machine, the browser twin (`machine-webcrypto` `documents.ts`, `policyEdit.ts`); old targets see only checkpoints | Admin machine and target; an old target gets `peer-too-old` |
| Coexistence | A whole document is a checkpoint with watermark 0; old builds refuse unknown kinds (fail closed) | Unchanged |
| Hard rule 3 | Rule 3 says a request is matched "after expansion of the aliases signed in the same policy body" (`threat-model.md:380`): a delta that uses an alias defined by another op, or a checkpoint, breaks "same body". Needs an amended wording (alias table = the folded state) or a rule that an op using an alias must be signed with the alias text in it | No change |
| Hard rule 4 | Amendment: no longer "base version equals current" | None |
| Tests to rewrite | `applyPolicy` cases (`policy.ts:419`), `nextPolicyBody*`, the "every constructor keeps `deny`" test (DL-10) per op, loader, T-16/T-38/T-80, `--index` paths | New tests only (WP3, WP4) |
| Spec rows | Hard rules 3 and 4, decisions 27, 54, 68, 128, 201, T-16, T-38, T-80, T-125, T-158, T-169, T-170, `app-module-parity` row 19, `command-aliases.md`, `deny-list.md` | Decision 54 text, row 19, three T rows (listed there) |
| Size | UNVERIFIED estimate: 2 to 3 times; D about 1.5 times | WP2 to WP6 of `policy-read-from-target.md` (WP1 built, decision 201) |
| Stale figure | T-80(f) still says "the 16 KiB sealed document"; `MAX_DOCUMENT_BYTES` is 64 KiB (`document.ts:30`), 16 KiB is `LEGACY_DOCUMENT_BYTES` (`:34`, older builds). Any delta design must count size against 64 KiB; T-80(f) should be corrected whatever is decided | |

## 6. Critique

How it can fail or be worse than fetch-before-sign:

1. **The signer no longer reviews the result.** Fetch shows the full list after the change (`policy-read-from-target.md` section 2); a delta shows one entry.
2. **Signing-time checks become runtime outcomes.** DL-7 says an allow that can never run is "a false sense of completion (P-2)" and is refused at signing; DL-8 lists overlaps with a block; `checkPolicySize` refuses over the cap before the passphrase; alias interactions are shown in the review. With deltas each of those happens on the target, later, possibly with the admin gone: a delta that is a silent no-op is exactly what P-2 forbids. Only a report channel back to the signer would fix it, and none exists for a refusal (T-162: no ack on `refused`).
3. **Staleness stops being visible.** `stale-base` tells the admin an assumption is outdated; a queued "allow X" applies later with no one asked again (within the apply window).
4. **Replay re-widens** unless a counter or an id set (kept until `notAfter`, stored apart from the policy store) exists.
5. **Dropped ops** (F, E): a monotone counter loses every op behind the highest seen, and no existing channel tells the signer.
6. **No single signed document.** The loader re-verifies one signature at every load; with a log, a missing middle op is undetectable without hash chaining. Checkpoints (C, D, E) are admin-signed whole documents, so the admin needs the folded state: for those variants fetch comes back, less often.
7. **A shared admin key makes per-signer counters weak** (copies everywhere, restored backups).
8. **State-dependent ops cannot be ops** (seed a peer list, alias change, renew): two mechanisms.
9. **Unsigned restricting ops are unusable for anything stored** (DL-11).
10. **Large blast radius** (hard rules 3 and 4, two documents kinds, twin, carriers) for a problem fetch-before-sign mostly closes online.

Advantages deltas really have that fetch-before-sign lacks:

1. **Offline target without a rebuild**: sign now, carry, apply on arrival (bounded by the apply window).
2. **Concurrent admin machines and quick sequential approvals without re-signing**: with fetch, two documents built on the same base mean the second is refused after the first installs and a new passphrase is spent.
3. **No dependence on the target's build or wakefulness at signing time**: fetch needs the target awake and new; ops do not (see section 7 for what fetch can offer instead).
4. **Per-op audit for free** (T-166: a CLI-signed policy left no trace).

## 7. Recommendation

**Keep fetch-before-sign; do not build deltas now. Fix its old-build and sleeping-target cost with a scoped way out, offered in place.**

Reasons, in order of weight:
1. A delta turns the signing-time refusals that protect the owner (DL-7 allow that can never run, DL-8 overlap, size cap, alias interaction) into runtime outcomes the admin may never see. That is the P-2 failure the project already refused once.
2. The strongest delta variant (E) still needs a counter that drops ops silently, a loader change, two hard-rule amendments and a second mechanism for state-dependent ops.
3. Checkpointed variants (C, D, E) bring a read back; pure variants (A, F) lose ops or the proof of the state.
4. Decision 201(a) already removed the poisoned-base bug without any of this.

**Cost fetch-before-sign puts on old-build and sleeping targets, and a scoped fallback (proposal, to add to `policy-read-from-target.md` section 5 and question 2).** Today an admin can still sign for a remote target: with no confirmed copy the edit is built on version 0 and a sentence says so (decision 201(b); the user rejected `--from-nothing`: no flag, no special mode). Fetch-before-sign would refuse before the passphrase for an old build (`peer-too-old`, no fallback, section 5 there) and for a sleeping one. Fallback consistent with "asleep AND old = a way out offered in place, no hidden flag", as a choice shown in the refusal itself:

| Situation | Way out offered in place |
|---|---|
| Asleep, wake MAC known (`machine wake`, decisions 62, 75, 97) | "mac-m2 is asleep: wake it now and read its policy? (y/N)" then the normal fetch. No MAC: say so and give the one-line fix (`machine peer ...` setting) |
| Old build (no `policy-read`) | Offer, in this order: update it from here when its signed policy already allows `machine cli update` for this machine (decision 89, T-61; whether the remote verb is built was not verified); else sign on the last CONFIRMED copy (decision 201(a)) and queue through the inbox, with the warning "built on version N read at T; mac-m2 refuses it if it changed; you will be told and must re-sign after updating it". No confirmed copy: the decision 201(b) sentence (version 0) |
| Both | Wake first, then the old-build row |

A refusal after a fallback signing spends a second passphrase: stated in the warning. Compare-and-set keeps this safe (hard rule 4): a wrong base is refused at the target, never applied.

Would flip toward a delta design (E or D) if all hold:
- offline-target edits become frequent in real use and the in-place fallback above is judged too weak;
- the user accepts amending hard rules 3 and 4 and a target state no admin reviewed whole (or limits ops to add-only, D);
- a design for reporting dropped or refused ops back to the signer exists, and a blind review accepts its replay and restored-backup cases.

Questions only the user can answer:
1. How often is a target offline or asleep when you edit its list, and for how long?
2. Do two admin machines really sign for one target within minutes?
3. Is a target state no admin reviewed whole acceptable for a widening op, even briefly?
4. Must an op that expires or is dropped be reported to the admin who signed it (needs a new channel)?
5. Is the in-place fallback (wake, update, sign on the confirmed copy with a warning) acceptable, given decision 201(b)?

## 8. Reviewer findings

| # | Point | Result |
|---|---|---|
| 1 | "A counter is mandatory" overreaches | Accepted, fixed (section 3 replay row): an id set kept until `notAfter` bounds replay; T-158's 2048 is the carrier cap. Conditions kept: set stored apart, windows bounded (`windowSeconds` is signer-chosen, `policyEdit.ts:357`) |
| 2 | Name the gap-tolerant counter | Accepted: option F, loss of skipped ops and cross-signer order stated as the real trade-off |
| 3 | Option E | Accepted: added. One part of the review not confirmed: `renewals` does not bound tombstones (it counts renewals of a call counter, `policy.ts:35`, `entryKey`); with a counter E needs no tombstones for replay |
| 4 | Cost on old-build and sleeping targets | Accepted: section 7. Not verified: whether `machine update <machine>` (decision 89) is built |
| 5 | DL-7 and P-2 into the recommendation | Accepted: first reason of section 7, critique item 2 |
| 6 | "Deltas bring fetch back" | Accepted: true only for checkpointed variants (C, D, E); reworded |
| 7 | Pending-head chaining (N+1 on pending N) | Not in v0.1 ("none identified"). Decision 201(a) makes pending never a base; I could not find where chaining is explicitly rejected, only that 201(a) supersedes "recorded when signed". The reason it fails, from `policy.ts:462`: if pending N is refused, superseded or never installed, N+1 is `stale-base`; this is the yoga6 failure again. Treated as rejected by 201(a), stated as my inference |
| 8 | Hard rule 3 wording | Accepted: section 5 row, `threat-model.md:380` |
| 9 | Restored target today | The target refuses any new document as `rollback` (`policy.ts:469-470`). I found no repair in code or spec: `machine policy install` goes through the same `applyPolicy` (`network.ts:530`), and `policy-read-from-target.md` check 9 points to `getting-started.md` for local recovery, which has no such section (searched). `policy-state.json` is a plain file (0644) that a hand edit could lower: not documented, not advised. Could not verify a procedure |
| 10 | Offline lifetimes | Fixed: 30 days transport (`document.ts:37`, `carriers.md:51`), 7 days default apply window (`policyEdit.ts:32`), refused `expired` after (`policy.ts:459`) |
| Info | `revocation.ts` cap | Fixed to `:9` |
| Info | T-80(f) 16 KiB | Noted in section 5 (stale; 64 KiB, `document.ts:30`) |
| Info | 16/64 KiB item | Removed from "not verified" |
| Info | No file-version cross-check at load | Verified, section 2 |
| Info | 2-3x | Kept as UNVERIFIED |

## 9. Not verified

- No test or run: reading code and spec only.
- Behaviour of a same-user process placing an older genuine policy file (load path only read, not exercised).
- Lockdown and pair cutting: no code found.
- Whether `machine update <machine>` and the wake MAC prompt are built as described; the exact current wording of the stale-base and `peer-too-old` texts beyond `requestsRemote.ts:9`.
- Not read in full: `carriers.md`, `command-aliases.md`, hard rules 1 and 2, the webcrypto twin, tests.
