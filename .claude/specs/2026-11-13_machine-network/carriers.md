# Carriers: online machines keep documents for the offline ones

**Status:** DESIGN v1.0 (MACH-119, 2026-12-24). BUILT in `machine-core` (pure): WP-1 wire frames and signed ack, WP-2 store, WP-3 round planner, WP-4 carrier choice (decision 191, rows T-156 to T-164). BUILT 2026-12-24 (first batch, tests only, no real daemon or second machine run): WP-5 store changes, WP-6 persistence (`carry.json`, daemon option, OFF by default), WP-7 shared handled ids and ack mapping. BUILT 2026-12-24 (second batch, in-process tests with fakes and loopback listeners, no real daemon or second machine run): WP-8 listener frames, WP-9 round client with back-off, WP-10 scheduler (no periodic job) with the start barrier, the local switches `machine carry` (visible in `machine status`) and default-on in `machine daemon`. BUILT 2026-12-24 (third batch, fakes and loopback listeners only, no real daemon or second machine): WP-11 origin fan-out at signing (one place, `put` of `distribute.ts`) with the origin copy in `carry-origin.json` adopted by the daemon, WP-12 `held by` in the distribution report, `machine admin policy ops` and `machine status` (D-C38 to D-C42). **Still NOT built:** `Retry delivery` from the origin file after a restart (the memory `Map` is unchanged), ops integration (WP-13), audit rotation of the new lines and threat rows T-172 to T-180 moved to Built (WP-14). Everything else below is NOT built. Completes decisions 174/175 ([peer-fallback.md](peer-fallback.md) Part 1, [replication-algorithm.md](replication-algorithm.md) strategy A): those decide WHAT a carrier is; this file decides who stores what, how it is handed over, what the admin sees, and how `policy-op` restrictions ([policy-deltas-candidate.md](policy-deltas-candidate.md)) ride on it.

**Requirement (user, 2026-12-21):** `machine admin approve` printed "stored by the relay" while two machines were online. Delivery must depend neither on the relay nor on the admin machine staying up.

## PARTIAL-DELIVERY WARNING

The admin line `held by ...` is true only once a carrier can hand the document over. Build order (section 10) puts the admin report after the round client: printing "held by thinkcentre" earlier is a false assurance (P-2). The "applied" status is true only with the target's signed ack, never with a carrier's claim.

## 1. User stories

1. **Sign while the target sleeps.** I allow or restrict a command on mac-m2, which is asleep. The passphrase is asked once; I am not told to "come back later".
2. **My admin machine goes off.** The admin machine hands the signed documents to the machines that are online (thinkcentre, yoga6) and may then be switched off or restarted: nothing is lost (today a restart loses them, `deliveryRetry.ts:17-18,45`).
3. **Two machines hold it.** Each holds a sealed copy it can neither read nor change. If one is switched off, the other still has it.
4. **The target wakes.** mac-m2 starts, asks its peers (and the relay if any) what they hold for it, checks the admin signature itself, applies it, and tells them to drop their copies.
5. **I see where it is.** `machine status` and the Documents page show, per machine and document: `sent` (signed here, no one confirmed), `held by thinkcentre, yoga6` (those machines said so), `delivered` (the target has it but cannot apply it yet, with the reason), `applied` (the target signed that it applied it), `refused` (cause and fix), `expired` (30 days passed, fix: `machine admin distribute <machine>`).
6. **A restriction.** A restriction I signed for a sleeping machine reaches it as soon as it meets any holder, within the document life (30 days). I am told when it is not applied yet and when it expired.

## 2. Facts read in the code (2026-12-24)

| Topic | Fact |
|---|---|
| Documents | `DOCUMENT_KINDS` includes `policy-op` (`document.ts:28`); 64 KiB max (`:31`); life at most 30 days, one constant (`:38,196`). Envelope (`kind`, `to`, `id`, `issuedAt`, `expiresAt`) is signed and readable by a carrier; payload sealed to the addressee (decision 78) |
| Relay inbox | Inbox loop: id already handled -> relay copy deleted as `superseded` (`inboxLoop.ts:284-288`); `unverified` (includes an unknown kind on an old build, inferred) -> deleted (`:244-247,299-301`); `deferred` and `waiting` -> kept and looked at every round (`:302-324`); `refused` -> audited and deleted (`:249-256,325-327`); `installed`/`already-installed` -> remembered in `inbox-state.json` (cap `MAX_HANDLED_IDS` 2048, `:29`) and deleted (`:332-341`) |
| Admin retry | `deliveryRetry.ts` keeps the documents in a process-memory `Map` (`:17-18,45`), re-verifies them before sending (`:158-167`), keeps what was not stored (`:173-182`). It also keeps the policy body, only to clear request notices once the target acknowledges (`:23-24,183-205`). Offline machines stay "not settled" (`:90-91`) |
| Direct delivery | `DirectCode` = `unknown-peer`, `unreachable`, `no-answer`, `peer-too-old`, `refused`, `unexpected-answer` (`directDelivery.ts:25`); refusals by the target are `REFUSAL_CODES` (`deliveryRetry.ts:95`) |
| Receive side | `deliver-document`: trusted non-revoked peer, rate limited (`peerService.ts:1177-1201`). Typed refusals: deferred reason or `waiting-predecessor` are answered as the refusal reason (`:1276-1280`); the sender then falls back to the inbox. `carry-put`: after hello, rate limited before parsing, for self goes to the applier and the ack is dropped silently (`:1210-1232`), otherwise into `CarryStore` (`:1233-1239`) |
| Unknown frame | An unknown message type is answered `unknown-message` (`peerService.ts:1327`); `deliver-document` is an unknown message when `deps.documents` is absent (`:1307`) |
| Applier | One function for inbox, direct and carry paths. `policy-op` goes to `admit` (`documentApply.ts:151-172,208`): `admitted` -> `installed`, `duplicate`/`covered` -> `already-installed` (`:167`), typed deferred reasons -> `deferred` (`:170`). Id handling in `applyDelivered` recorded no handled id (read 2026-12-24: the set was a local of `startInboxLoop`, `inboxLoop.ts:185`; fixed by D-C29) |
| Store as built | 32 per addressee, 256 documents, 4 MiB (`carry.ts:14-17`); read 2026-12-24: `evictOldest` took the oldest `issuedAt` of the candidates whatever the kind (so D-C12 needed code, now D-C26); `NOT_CARRIED_KINDS = ['admin-key-copy']` only in the planner (`carryPlan.ts:14`), the store did not refuse it (now D-C25); `policy-op` is carried by the planner |
| Wake | Wake-on-LAN for delivery exists for the CLI only; "the daemon and the page never wake" (`deliveryWake.ts:8-11`) |
| Old builds | An old build answers `unverified` to an unknown kind, a newer one `unknown-kind` -> `peer-too-old`; an op through the relay inbox to an old build is deleted (policy-deltas-candidate.md section 7, lines 221-222, decision 41 line 436; not re-read in code) |

## 3. Model

### 3.1 What a carrier stores

The signed, sealed document exactly as built by the admin machine, plus signed acks and a small tombstone list. A carrier can neither read (sealed to the addressee), forge (admin signature over the sealed blob), nor alter (one flipped bit fails `verifyDocumentEnvelope`); it can withhold, delay, replay and see the envelope (T-124 to T-128). It stores every kind except `admin-key-copy` (D-C8), including `revocation` and `policy-op`.

### 3.2 Who may be a carrier (D-C10)

- Eligible: any trusted, non-revoked peer that answers a carry frame (so its build supports it), minus the addressee. Not "the admin machine only": a machine needs no admin key to hold a sealed document.
- Two local switches, both visible in `machine status`: `carry-hold` on the carrier (off: it answers `carry-stored refused: not-a-carrier` with the fix) and `carry-exclude <machine>` at the origin (never chosen). The default is Q1.
- Limits per carrier (existing, `carry.ts:14-24`): 32 per addressee, 256 documents, 4 MiB, 64 KiB each, 128 ids and 128 acks per `carry-have`. Life: `min(expiresAt) + 30 s` skew, never extended, so never beyond the 30 days of the envelope (`document.ts:38`).
- New (D-C12): `revocation` and `policy-op` are evicted last. A carrier full of them answers `refused: quota` (visible to the admin) instead of dropping one. Reason: a restriction must not be pushed out by older allows, and the carrier can see the kind.

### 3.3 Hand-over protocol

Frames are the built ones (section 9.1); mapping to the generic API of section 5: `hold` = `carry-put`, `have` = `carry-have`, `get` = `carry-want` + `carry-doc`, `ack` = `carry-ack`. All run inside an authenticated session after `hello` and the revocation merge.

1. The returning machine (or any dialer) sends `carry-have`; the listener answers with its own, its documents for the dialer first (`carryHaveFor`).
2. Each side applies the peer's acks (verified against the addressee registration; unverifiable ones are ignored).
3. The side that holds documents for the other pushes: for its own addressee `deliver-document` (applier at once, `deliver-ack`), otherwise `carry-put` answered by `carry-stored`. At most 32 per session, oldest `issuedAt` first (D-C20), sequentially, so a whole policy reaches the target before its successor in the same session.
4. The other side pulls what it lacks with `carry-want`.
5. The addressee signs a `carry-ack` for `installed`, `already-installed`, `superseded` and sends it in the same session; the carrier that just delivered drops its copy on the `deliver-ack`, the others on the gossiped ack.

**Exactly once (effect), at least once (delivery).** Duplicates are normal; the effect happens once because of the document id plus the target's own state: a handled id (`inboxLoop.ts:284-288`), policy `baseVersion`, serial rules, grow-only revocations, op `duplicate`/`covered`. Today the handled set belongs to the inbox loop only (`:185`): D-C15 makes ONE handled set shared by the inbox, `deliver-document` and carry paths, so a relay copy arriving after a carrier copy is `superseded` and deleted without running an installer.

**Refusal back-off (D-C13).** A document that the target does not ack stays held, so it must not be re-offered at every meeting. Per (carrier, peer, id): content refusal (`refused`, `unverified`, `unknown-version`, `peer-too-old`): again after 1 h, doubling up to 24 h; typed deferred reason (`store-*`, `not-yet-valid`): 10 minutes; `waiting-predecessor`: only after its predecessor was handed over, else 10 minutes. The back-off is in memory (a restart retries once: harmless).

**Ack outcomes (D-C14).** Ack only after the applier said `installed` or `already-installed` (for ops: after the read-back of the commit, decision 44). Never for `deferred`, `waiting`, `refused`. The reason of a held or refused document reaches the admin through the live `op-status` / `policy-read` frames (policy-deltas-candidate.md line 173, display only), not through acks (D-C24).

**Offline 30 days or more.** The document expires at `expiresAt`; carriers drop it (+ skew); the origin marks the row `expired` with the fix `machine admin distribute <machine>` (passphrase, signs fresh documents). The envelope is not extended (v3 envelope refused in decision 174). What this means for restrictions is Q2.

### 3.4 Discovery, wake, gossip

- Origin at signing: dials the addressee (direct, optional CLI wake as today), then every trusted peer (3 s each, as in the v0 design): those that answer `carry-stored` are the holders, at most 8 peers plus the origin's own copy (`chooseCarriers`, built).
- Contact (USER DECISION 2026-12-24, [2026-12-24_carriers-contact-triggers.md](2026-12-24_carriers-contact-triggers.md), replaces D-C4's 10-minute timer): NO periodic contact job and NO announce. A round (every trusted non-revoked peer, recently reached first, sequential, 3 s to connect each) starts on: daemon start, wake from sleep (clock gap), network change, and a document stored at a holder (that addressee is tried once at once). Plus a one-shot retry per (peer, document) armed only by a typed deferred refusal. Built as D-C34.
- Wake (D-C18): a carrier never wakes a machine. Only the admin CLI may, at signing, with `--wake` (`deliveryWake.ts:8-11`). A woken target dials its peers itself.
- Gossip (D-C17): no holder list travels. A carrier's claim `held by X` comes from its `carry-stored` and is refreshed when its id shows in that carrier's `carry-have`; it is displayed as "reported by". The only gossiped proof is the signed ack.

### 3.5 Admin status and the origin copy (D-C16, D-C23)

- The origin keeps its own copy in `carry.json` (it is a carrier too), replacing the memory-only `Map` of `deliveryRetry.ts`: the "Retry delivery" button survives a restart. Extra data not inside the sealed document (the policy body that clears request notices, `deliveryRetry.ts:23-24,183-205`; the notice list) goes to a sidecar `carry-origin.json` at the origin, keyed by document id, dropped with the copy.
- When the origin sees a verified ack for a `policy` it holds the sidecar of, it clears the covered notices under the same `mayClearWith` rule as the direct path, not before.
- Status derivation, per (machine, document): `sent` = signed, zero confirmations; `held by` = carriers that answered `carry-stored` (named, with age of the claim); `delivered` = target answered a deferred/waiting reason live; `applied` = verified signed ack or direct `deliver-ack` `installed`/`already-installed`; `refused` = target refusal with cause; `expired` = `expiresAt` passed without ack.
- Text, parity rule: one `formatDistribution` for CLI and page (unchanged from the old 3.7 design, example kept in section 9.3).

## 4. Threats (proposed rows, to add to threat-model.md after T-171)

Existing rows still hold: T-122 flood, T-123 disk, T-124 tamper, T-125 replay, T-126 withhold, T-127 ack, T-128 metadata, T-129 frame before hello, T-130 no purge, T-156 to T-164.

| Row | Concern | Control | Residual |
|---|---|---|---|
| T-172 | A carrier withholds only restrictions or revocations (kind is readable) while handing over allows | Several carriers plus the relay inbox; the admin sees `applied` only on a signed ack and warns when a `policy-op`/`revocation` has no ack after 24 h and 20 days (D-C23) | All carriers of one document hostile: waits for the relay or expiry; shown as not applied, never as done |
| T-173 | Eviction pushes a restriction out of a full carrier (flood of genuine old documents, or many allows) | Protected kinds evicted last, `refused: quota` named to the admin (D-C12); replays are only genuine admin-signed documents, so the flood is bounded by what the admin signed (inference) | A carrier full of protected documents refuses new ones: other carriers/relay |
| T-174 | Re-offer loop: a document the target refuses is offered at every meeting (CPU, audit lines, rate limit hit) | Per (carrier, peer, id) back-off (D-C13), 30 per minute limiter, one audit line per round and peer | A bounded retry per day per document |
| T-175 | Metadata: a carrier learns WHEN a machine came back and which documents it pulled and acked | Extension of T-128/T-160, to the user's own machines; no payload, ids and kinds only | Accepted, listed in Q1 as a reason for `carry-exclude` |
| T-176 | A carrier lies in `carry-stored` (claims to hold, or to have delivered) so the admin believes it is safe | "held by" is displayed as a claim; `applied` needs the target's signature; the origin keeps its own copy | The admin may over-trust `held by`: the doc says "reported by" |
| T-177 | A carrier machine is compromised (full local access) | It holds only sealed signed documents; it can delete, delay, replay, learn the envelope, never read or forge; a revoked carrier is closed at the revocation merge (T-159/T-161) | Same as T-126 |
| T-178 | Ordering: a policy v7 held by carrier C and its predecessor v6 held by D; or a gap | Oldest-first sequential hand-over per session (D-C20); the target asks every peer; `waiting-predecessor` is not acked and is re-offered after the predecessor (D-C13); ops are idempotent by op id (inference from decision 44) | The gap closes when any holder of v6 meets the target; shown as `delivered: waiting` |
| T-179 | Old build: an op or unknown kind is refused or, via the relay, deleted, so the restriction is silently lost | Carriers delete only on a verified ack, never on refusal: the copy stays (safer than the relay, which deletes, `inboxLoop.ts:299-301`); the capability gate of policy-deltas 7 stays for the relay path; the admin sees `refused: peer-too-old` with `machine cli update on <machine>` | The restriction is not effective until the target is updated: said in the row |
| T-180 | Start window: the target accepts a command in the seconds before its first round, with a restriction still held by a peer | Optional bounded start barrier (Q3); the same window exists today with the relay inbox (poll interval) | Accepted unless Q3 chooses a barrier |

## 5. Interplay

### 5.1 Relay inbox (both present)

The origin puts the document in the inbox AND hands it to carriers when a relay token exists (old D-C1). Whichever arrives first is applied; the second is `already-installed` (shared handled set, D-C15) and is acked: the inbox copy is deleted as `superseded` (`inboxLoop.ts:333-339`), the carriers drop on the signed ack. The relay is "one more carrier whose ack is a deletion". No relay: carriers only; no change to the relay protocol.

### 5.2 `policy-op` restrictions (guarantee level)

- Carried as any kind (the planner does not filter it, `carryPlan.ts:14`); a carrier holds it sealed and does not know it is a restriction beyond `kind`.
- Guarantee: eventual application while the document is valid (at most 30 days) provided the target meets at least one holder (or the relay with the capability gate); not a time bound; not a guarantee against a machine offline longer than the life. Shown to the admin as `applied` / `not applied yet` / `expired`, never silently.
- Restrictions beat concurrent allows once both are applied (fold, policy-deltas), so order of arrival does not matter between ops; whole policies keep `baseVersion` rules.
- Fixes: protected eviction (D-C12), no deletion on refusal (T-179), expiry warning (T-172), start barrier option (Q3), `op-status` for live reasons (policy-deltas P5).
- A restriction that expired unapplied needs a fresh signature (`machine admin distribute`, or a whole policy that reads the target's state first, `policy-read-from-target.md`).

### 5.3 Future distributed mode (MACH-171) and the generic API

No file of this spec mentions MACH-171 (grep, 2026-12-24): the API below is my proposal for "store-and-forward brick", not checked against its requirements (D-C22). `CarryStore<E>` in `machine-core`, pure, with injected `verifyEnvelope(e, ctx)`, `kindRules` (carried kinds, protected kinds, caps) and `verifyAck`:

```
hold(e)  -> stored | duplicate | refused(reason, message)
have(for?, limit) -> { held: id[], acks: Ack[] }
get(id)  -> e | refused
ack(a)   -> verified | unverifiable | invalid      (drops the copy)
```

- Reuse: task, queue, flow documents are new kinds with a `to` (one named addressee), an `id` and an `expiresAt`; they get hand-over, quotas, back-off, status for free.
- Not provided: competing consumers or "exactly one of N takes the task" (the ack is per addressee), ordering across ids, delivery without an expiry. A queue needs its own claim protocol on top.
- Wire names stay `carry-*`; the current store imports `verifyDocumentEnvelope` directly (`carry.ts:3`), so the injection is a refactor (WP-5).

## 6. Migration and old builds

- No envelope change, no new document kind (carry frames are not documents).
- Old build as carrier: answers `unknown-message` (`peerService.ts:1327`) -> not a carrier for that session, the sender names it (`machine cli update on <m>`) and still uses the relay.
- Old build as addressee: unknown kind refused or `unverified`; the carrier keeps the copy (no deletion); the admin sees the refusal (T-179).
- Old admin machine: keeps printing "stored by the relay" (cosmetic).
- `carry.json` carries `v: 1`. A file with a newer `v` is left untouched, named in a `[warn]` with the fix (update), and the daemon holds nothing for that run (D-C19); a damaged file moves to `carry.json.bad` (built store rule, 3.2).
- Switch-on is gradual: nothing changes until WP-6 wires the listener; the origin fan-out (WP-10) is the last behaviour change on the signing path.

## 7. Decisions taken here

Kept from v0: D-C1 (origin + answering peers, at most 8 peers), D-C2 (`carry.json`, bounds of decision 174, re-verified at load), D-C3 (`carry-have` hand-over, `deliver-document` for the addressee), D-C4 (daemon rounds), D-C5 (signed ack, no GC by "newer"), D-C6 (no purge for a revoked addressee, never a carrier), D-C7 (`held by` report), D-C8 (`admin-key-copy` not carried), D-C9 (`carry-stored`). New:

| # | Decision | Why |
|---|---|---|
| D-C10 | Any trusted non-revoked peer that speaks carry frames may hold; local `carry-hold` off switch and origin `carry-exclude`; default per Q1 | A carrier needs no key; the user keeps control per machine |
| D-C11 | `policy-op` carried like any kind; the capability gate protects the relay path only | A carrier deletes only on a verified ack, so it cannot lose an op the way the relay does |
| D-C12 | `revocation` and `policy-op` evicted last; full -> `refused: quota`, never silent | Security documents must not lose to allows; kind is visible to the carrier |
| D-C13 | Per (carrier, peer, id) re-offer back-off: 1 h doubling to 24 h for refusals, 10 min deferred, after-predecessor for waiting | Not acked means held, not "offer forever" |
| D-C14 | Ack only after `installed`/`already-installed` (ops: after read-back); never for deferred, waiting, refused | A false ack makes carriers drop the only copy |
| D-C15 | One handled-id set shared by inbox, direct and carry paths | Relay and carrier copies of one id apply once |
| D-C16 | Origin copy lives in `carry.json` with sidecar `carry-origin.json`; `deliveryRetry` reads it | Survives restart; notice clearing needs data outside the sealed document |
| D-C17 | No gossip of holder lists; "held by" is a claim, only the signed ack proves | A list can lie and leaks more metadata |
| D-C18 | Carriers and the daemon never wake machines | Hard rule of decision 62, T-164 |
| D-C19 | `carry.json` has `v`; newer version untouched and named | A downgrade must not destroy held documents |
| D-C20 | Hand-over: oldest `issuedAt` first, sequential, cap 32 per session | Predecessor policy arrives before its successor |
| D-C21 | Carrier life = envelope `expiresAt` + skew, never extended; past it the origin shows `expired` | The envelope cap is 30 days (`document.ts:196`), a longer life needs a v3 envelope (refused, decision 174) |
| D-C22 | Generic `CarryStore<E>` with injected verifiers; wire names unchanged; no queue semantics | Reuse for MACH-171 without a second store |
| D-C23 | Status vocabulary `sent`, `held by`, `delivered`, `applied`, `refused`, `expired`; warning when a restriction or revocation has no ack after 24 h and again 10 days before expiry | The user asked for sent/held/delivered/applied |
| D-C24 | Held/refused reasons come from live `op-status`/`policy-read`, not from acks | Acks stay final-only; reasons are display only |
| D-C25 | `CarryStore` options `verifyEnvelope` (default `checkCarriedDocument`), `kindRules { protected, notCarried }`, `caps`; `kind` is a string. Defaults: protected `revocation`, `policy-op`; not carried `admin-key-copy` (refused `not-carried`, D-C8 now enforced by the store, not only the planner) | Reuse for MACH-171 (D-C22) without a type parameter: the document stays `SignedDocument`-shaped, a full `CarryStore<E>` is NOT done |
| D-C26 | Eviction: an unprotected document goes first (oldest `issuedAt`; at the global quota unknown addressees first). Only protected candidates: the NEW protected document is refused `quota` and not remembered as evicted (taken once room exists); a new unprotected one into a protected-full store is refused `quota` as before | D-C12 without ever dropping a restriction or revocation; a remembered refusal would block it until expiry |
| D-C27 | `carry.json` = `{ v: 1, documents, acks, evicted }`, atomic write, mode 0600, coalesced 1 s, flush at daemon stop; load re-verifies everything. Newer `v` or no pinned admin key: store OFF for the run, file untouched, `[warn]` with the fix. Damaged: moved to `carry.json.bad` (replaces an older `.bad`), `[warn]`; not movable: start fails. No rewrite at load. Expired entries dropped as a plain line, other drops `[warn]` with count and cause. A failed write: one `[warn]` per distinct cause, retried at the next change | D-C19; an empty store must never overwrite an unreadable file |
| D-C28 | The daemon wires `deps.carry` only with the option `carry` (not passed by `machine daemon`). With it the machine only RECEIVES `carry-put`; an enrolment after start needs a daemon restart | The default-on switch is a later package (Q1 is decided but not wired) |
| D-C29 | ONE `HandledIds` per daemon (`handledIds.ts`, same `inbox-state.json`, same format), shared by the inbox and `deliver-document` / `carry-put` for self. The direct path records after the audit line succeeded and flushes at once; a flush failure is a problem line, not a refusal (the document IS installed). The direct path still runs the applier for an already handled id (only the inbox skips): a junk document with a known id must not get a false ack | D-C15; the set holds only ids of verified documents. A corrupt `inbox-state.json` now stops the daemon at start even without a relay (message names the file and the fix) |
| D-C30 | `carryAckOutcomeOf(status, { replayed })` in `machine-core`: `installed`/`already-installed` acked as such, `superseded` for a replayed handled id, never for deferred, waiting, refused, unverified, unopenable, error, not-enrolled, blocked; an unknown status throws. Not used by any code yet (signing the ack is WP-9) | D-C14. `admitOp` returns `ack: true` for `refused` (relay deletion semantics): it must NOT feed a carry ack |
| D-C31 | Listener (WP-8): the DIALER drives, the listener answers. `carry-have` -> own `carry-have` (documents for the dialer first) after applying the dialer's acks; `carry-want` -> `carry-doc` or `refused unknown-document` (also for a revoked addressee); `carry-ack` -> silent (counted in one audit line). `carry-put` is now answered `carry-stored` (stored, duplicate, or refused with the store's reason) whenever the document names a usable id, a plain `refused` otherwise; for THIS machine `stored` = installed, `duplicate` = already installed, refused = the typed applier reason. These three frames: 120 per peer and minute, `carry-put` stays 30 (a 32-document push stops at the 31st with `rate-limited`, retried once, D-C13). Frames before the hello are `refused carry-before-hello`; the per-message revoked check closes a revoked peer | A listener that never pushes keeps one request/response order on the wire; changes the silent success of `carry-put` (nothing sent it yet); the push cap 32 vs 30 per minute mismatch is real and handled, not removed |
| D-C32 | Acks (WP-9): every document this machine applies (`deliver-document`, a carried `carry-put` for itself, or a pull) gets a SIGNED ack (`carryAckOutcomeOf`, identity key) stored in its own `CarryStore` (tombstone, shown in its `carry-have`). A holder drops its copy ONLY through `CarryStore.applyAck` on a verified signed ack: after delivering it sends ONE more `carry-have` and reads the acks; an addressee that pulled sends a `carry-ack` frame then the same final `carry-have` (it proves the peer processed the ack before the session closes). The unsigned `deliver-ack` alone never deletes anything; a document acked by `deliver-ack` without a verifiable signed ack is kept and said | "Refused documents are never deleted without a verified signed ack" and a clean close |
| D-C33 | Back-off (D-C13 made code, `carryBackoff.ts`): content refusal 1 h doubling to 24 h; deferred and waiting 10 min doubling to 1 h (the cap is new: the spec said 10 min, the triggers analysis "10 min then doubling with a cap"); `waiting-predecessor` is also released as soon as another document reaches that peer; per (peer, id), memory, 1024 entries. A deferred or waiting answer is returned to the scheduler as a one-shot retry (`retryAfterMs`). The pull side uses the same back-off for a document of its own it refused | A document must not be re-offered at every meeting; the retry is the only clock |
| D-C34 | Scheduler (WP-10, `carrySchedule.ts`, no periodic contact job, no announce): triggers `start`, `wake`, `network`, `enrolled`, `stored`, `retry`. A LOCAL check every 30 s (dials nothing) sees a clock gap above 90 s (wake) or a change of the external interface addresses (network). Rounds are sequential, never overlap, a trigger arriving meanwhile merges into one more round. One dial per peer per round; a peer that ANSWERED is not asked again by a round within 5 min, one that did not may be tried again after 30 s (a link that just appeared: a plain 5 min limit would have lost the network-change case); a stored document dials its addressee at once except within 30 s of the last dial (flood guard; the spec said "same 5 min limit", which would defeat "at once"); retry timers of one peer that fall together share one dial. A peer is checked trusted and not revoked right before every dial. The code has no wake dependency (a test reads the source) | The user's triggers; corrections of two spec details found while writing the fake-clock tests |
| D-C35 | Switches (Q1): `<configDir>/carry-settings.json` `{ v: 1, hold, exclude[] }`, `machine carry [on|off|exclude <m>|include <m>|--reset]`, read at every use (no restart), shown by `machine status` (a `[warn]` row on the screen when off or with exclusions, a log fact when default). `hold` off: `carry-stored refused not-a-carrier` with the fix, nothing is pulled for third machines, the machine still receives and acks its own. `exclude`: this machine never pushes a document for a THIRD machine to that peer (its own documents are still delivered). A damaged file fails closed (hold off, nothing handed to a third machine) with a `[warn]` naming the fix | Local owner control, nothing a peer can change |
| D-C36 | Start barrier (Q3): `carry-contact.json` remembers when each peer last answered; at start, if a still-trusted peer answered last time, `run` frames (only them, never the carry frames or the hello) wait up to 5 s or until the first round ends. Before the scheduler starts the gate is shut (no window between the listener binding and `start()`). A damaged contact file is a `[warn]` and no barrier | Q3 option B; T-180 |
| D-C37 | Enrolment after start (technical decision 2 of the coordinator): `PeerServiceDeps.carry` is a getter; while not enrolled a 30 s LOCAL watch looks only at the admin pin; when it appears the store opens, the scheduler starts and the log says so, no restart. Not a contact timer (nothing is dialed by it) | Cheap, so done |
| D-C38 | The origin copy lives in `<configDir>/carry-origin.json` (`{ v: 1, entries }`, 0600, atomic, file lock), NOT in `carry.json` (changes D-C16): the CLI that signs and the daemon are two processes and the daemon rewrites `carry.json` from memory. Entry = meta, sealed document, sidecar (policy body or notice list), holders (claims with date), `applied`. The daemon ADOPTS the copies into its store at open and before and after every dial (`adoptOrigin`), so the origin is a carrier too. A store refusal `acked` (tombstone from a verified signed ack) closes the entry as `applied`: document and sidecar dropped, facts kept 7 days, the sidecar clears the notices (`clearNoticesAfterPolicyAck`, the same function as the direct path). Any other refusal is a `[warn]` once and the copy stays; hold switch off: nothing adopted, `[warn]` once; damaged file: `[warn]` naming file and fix, never an empty list; 512 entries at most, full of live ones refuses loudly | Never two copies of the logic; refused documents are never deleted without a signed ack |
| D-C39 | ONE place: `put` of `distribute.ts`, after a failed direct attempt, via `CarryFanOut.handOver`. `directDeliveryFor` registers its fan-out for the function it returns (`registerCarry`), so every command and the page paths get it without editing the call sites; a fake `direct` has none; `directDeliveryFor(..., { carry: false })` opts out. Outcome mapping `carryOutcomeOf`: `unreachable`, `no-answer`, `peer-too-old`, a typed temporary refusal (`classifyCarryRefusal`) as `deferred`; a content refusal or `unexpected-answer` is passed to the planner and skipped; `unknown-peer` is not carried. The planner (`chooseCarriers`) chooses, at most 8 peers sequentially, one dial per document and carrier; a carrier that could not be connected is not dialed again in the same command. The own copy is written BEFORE the first dial | Crash while dialing loses nothing; no wake (D-C18) |
| D-C40 | Report: `report.held[]` (`by` = machines that answered `carry-stored`, refusals with cause, `note` when nobody else holds it). With no relay, a machine held by at least one other machine is no longer `offline`; with none, today's `offline` line stays and the detail says only this machine keeps a copy. A fan-out that throws or an own copy that cannot be written is a `[warn]` in the report, never silent | `held by` is a claim (T-176) |
| D-C41 | Text: row `held by thinkcentre, midgard2, this machine (reported by them)` (` and the relay` when the inbox took it too); `[warn]` when exactly one other machine holds it. Page rows keep the four `DeliveryState` values (the app module switches on them): held without relay is `offline` with `heldBy` and a reason that says it is not applied until the target signs. `machine admin policy ops`: a line under each not-final restriction names the holders; `machine status`: one `carry: for <machine>: ...` line per live document, `[warn]` for expired (fix `machine admin distribute <machine>`) and, for `policy-op` and `revocation`, after 24 h and within 10 days of the end; JSON `documentsSigned` | D-C23, T-172, T-176 |
| D-C42 | `putToCarrier` (`carrySync.ts`): connect, revocation hello, `carry-put`, `carry-stored`; results `stored`, `duplicate`, `refused` (reason, message), `failed` (cause, `unreachable`). A build without carriers is `failed` with `machine cli update`. `stored` and `duplicate` count as holders | One dial per document and carrier is simple; a session per carrier for several documents is a later optimisation |

## 8. Product decisions (Q1 by the user; Q2-Q4 by the coordinator, to be confirmed by the user)

Each question keeps its options and recommendation for the record.

**Q1. Who holds documents, and how often do machines call each other?**
Load: a small file (at most 4 MiB), a timer, and a handshake with each trusted peer every 10 minutes ONLY while the machine holds something for someone, plus at start, resume and when a peer appears. Privacy: a holder learns who is offline, which kinds, and when a machine came back.
| Option | Does | Pro | Con |
|---|---|---|---|
| A. On everywhere, local off switch, `carry-exclude` at the origin | Every trusted machine holds and dials by default | Works with no setup, best resilience | A laptop on battery or a work machine takes part until you switch it off |
| B. Opt-in per machine (`machine carry on`) | Only machines you enable | No surprise load | A forgotten machine means fewer holders and the old "stored by the relay" outcome |
| C. A: on, but rounds only on events (start, resume, announce), no 10-minute timer | Less traffic | Lower battery cost | A machine that stays up and meets a returning peer only through the timer would not give the document until an event |
Recommendation (before the contact-trigger decision): A, with the timer only while something is held. FINAL: option A without the timer (the shape of option C): see D-C34. The switch is visible in `machine status`. Not measured on a real machine (no benchmark without your approval).

### Q2-Q4: decided by the coordinator (2026-12-24, not yet confirmed by the user)

| Q | Decision | Consequence in this design |
|---|---|---|
| Q2. Restriction for a machine offline > 30 days | Option A: shown as `expired`, with a warning in `machine status` and on the page (24 h and 10 days before, and after) and the fix `machine admin distribute <machine>` | No protocol change. Option B (re-sign prompt on return) stays a later page prompt |
| Q3. Start window of a returning machine | Option B: runs wait up to 5 s at start or resume for the first round, only when a known peer was reachable last time | Barrier in the scheduler (WP-10). Still to check: how the daemon accepts runs at start (section 11) |
| Q4. Holders waking machines | Option A: never (D-C18), matches "wake off by default" | No wake path in the carry code; a test asserts it |

Q1 is decided by the user (2026-12-24, relayed by the coordinator): option A, every trusted peer holds and carries sealed documents by default (his base request: an offline machine receives its documents via another peer). Local off switch and exclusion at the origin; the 10-minute timer is replaced by the event triggers (user decision of the same day). BUILT: `machine daemon` passes the `carry` option; the switches are `machine carry off|on|exclude|include` (D-C35).

## 9. Existing design details (built or kept)

### 9.1 Wire details fixed by WP-1 and WP-2 (2026-12-22)

- `carry-have { held: id[<=128], acks: CarryAck[<=128] }`, `carry-want { id }`, `carry-doc { document }`, `carry-stored { id, status: stored|duplicate|refused, reason?, message? }` (reason up to 64 and message up to 512 characters, both required for `refused`, forbidden otherwise), `carry-ack { acks: CarryAck[1..128] }`. Every frame at most 64 KiB + 512 B, size checked before the fields, no unknown field, no duplicate id in `held`. `carry-put` unchanged (`peerService.ts:1210-1240`).
- `CarryAck { v: 1, id, to, outcome, exp, sig }`; `sig` = identity-key signature of canonical `{v, id, to, outcome, exp}` under domain `machine/carry-ack/v1`. Verdicts `verified`, `unverifiable` (no registration for `to`), `invalid`; a refusal outcome can neither be built nor parsed.
- Tombstones keyed by (addressee, id); a tombstoned id is refused with reason `acked`. A copy for a revoked addressee is held, never offered. Inventory = the 128 most recent offerable documents (by `issuedAt`, documents for the peer first) and the 128 most recent acks.
- `serialize()` / `restore(data, ctx, identityKeyOf)` re-verify everything (acks first) and return counts of dropped entries; a non-snapshot throws (caller moves the file to `carry.json.bad`). Evicted ids capped at 1024, acks at 256.

### 9.2 Planner and carrier choice (WP-3, WP-4)

- `planCarryRound`: revoked peer -> `refused`; otherwise applies the peer acks, returns `push` (at most 32, the peer's own as `deliver-document`, the rest `carry-put`) and `want` (at most 32), each with `truncated`. Push order: documents for the peer, then oldest `issuedAt`, then id.
- `chooseCarriers`: eligible = answered, trusted, not revoked, not the origin, not the addressee; `delivery` before `handshake`, then uuid; at most 8 peers, the origin keeps its own copy in addition (so `held by` can name 9). Carried outcomes: `unreachable`, `no-answer`, `peer-too-old`, `deferred`; any other counts as a content refusal and is reported.
- Oracle: `selectPush` is plugged into the strategy-A simulator, same held/installed/handled/sent counts on 60 random and 60 converging timelines and S-1, S-3, S-4, S-5, partition. S-2, S-6, S-7 have no function in `replication/scenarios.ts` (not verified that the oracle reproduces them). `policy-op` is excluded from the simulator (policy-deltas decision 48).

### 9.3 Admin text (unchanged D-C7)

```
[ok] approval of yoga6 delivered to thinkcentre, midgard2 (direct)
[ok] not online, held for them:
       mac-m2           held by thinkcentre, midgard2, this machine (reported by them)
       pc-wfollonier    held by thinkcentre, midgard2, this machine and the relay
[warn] mac-m2 is held by 1 machine only (this machine): run `machine admin distribute mac-m2` when another machine is online
```

A carrier is named only after `carry-stored`; a refusing or timed-out one is named with the cause. Zero carriers and no relay: today's `offline, not told yet` line.

## 10. Work packages, build order

TDD (P-7): every row is a failing test first, saved red. Pure logic in `machine-core`; I/O behind an injected file system (as `carry.json` and the generation store) and an injected `PeerSession` fake with a controllable clock; no real network, no timer, no stress run. The e2e tests use in-process daemons on isolated config dirs.

| WP | Where | Tests (file: test) | Notes |
|---|---|---|---|
| 1-4 BUILT | `machine-core/carryWire.ts`, `carryAck.ts`, `carry.ts`, `carryRound.ts`, `carryPlan.ts` | existing | See 9 |
| 5 BUILT | `machine-core/carry.ts` | `carryKindRules.test.ts` (red first): protected kinds evicted last, all-protected answers `quota`, `admin-key-copy` refused, injected envelope check with a fake kind `task` held, acked, expired, restored | D-C25, D-C26. No `CarryStore<E>` type parameter; a protected carrier-full case with unknown addressees is not tested separately |
| 6 BUILT | `machine-cli/carryFile.ts`, `daemonEntry.ts`, `peerService.ts` (`CarryDeps.onChanged`) | `carryFile.test.ts` (fake fs and timer, red first), `peerServiceCarry.test.ts` (onChanged), `carryDaemon.test.ts` (option off / on / not enrolled / damaged file) | D-C27, D-C28. Mode 0600 asserted on the fake fs only (Windows ignores it); acks are not yet persisted by any caller (no ack path before WP-8/9) |
| 7 BUILT | `machine-core/carryAckOutcome.ts`, `machine-cli/handledIds.ts`, `inboxLoop.ts`, `peerService.ts`, `daemonEntry.ts` | `handledShared.test.ts` (red first), `carryAckOutcome.test.ts` (written with its code, not seen red) | D-C29, D-C30. Not covered: a real relay copy arriving after a real peer delivery in one daemon |
| 8 BUILT | `peerService.ts` | `carryFrames.test.ts` (21 tests, red first): frames before hello or revocation merge refused; revoked peer closed; unknown field, over 128 ids, 30 per minute refused; `carry-put` answered `carry-stored` (also for the addressee, which today answers nothing, `:1231`); `carry-want` of an unknown id refused; `carry-hold` off answers `refused: not-a-carrier` | Same shape as the `carry-put` tests |
| 9 BUILT | `machine-cli/carrySync.ts`, `carryOwn.ts`, `machine-core/carryBackoff.ts` | `carryE2e.test.ts` (16 tests against real loopback listeners with fake appliers) and `carryBackoff.test.ts`, red first. Not covered: the relay-inbox second copy case and the 24 h end of the 1 h doubling inside a session (the doubling is in `carryBackoff.test.ts`). Planned list: A signs, B offline, C and D hold; B meets C, installs, acks, C and D drop; with no relay; with a relay inbox that also holds it (second copy `already-installed`, deleted `superseded`); revoked carrier refused; tampered copy refused and not acked; waiting policy not acked, predecessor first in the same session; old build refusal backs off 1 h, 2 h, ... 24 h (fake clock); a `policy-op` for an old build is kept | Oracle: 9.2 |
| 10 BUILT (rewritten to the contact triggers) | `machine-core/carrySchedule.ts`, `machine-cli/carryRuntime.ts`, `carryContact.ts`, `carrySettings.ts`, `cliCarry.ts`, `daemonEntry.ts` | `carrySchedule.test.ts` (24), `carryRuntime.test.ts` (10), `carryCli.test.ts` (11), `peerServiceBarrier.test.ts` (2), red first. Original plan, superseded where it names a periodic round, an announce or `carry-hold`/`carry-exclude` as code names: round at start, resume, announce; one dial per peer per 5 min; backoff 5 to 60; periodic only with something held; never calls the wake path; off switch; revoked peer never dialed; `carry-exclude` honoured; barrier (if Q3 = B) releases after 5 s or the first round | Fake clock and random; U-1 (idle-suspend) test: a carry session is not activity |
| 11 BUILT (partly) | `machine-cli/carryOrigin.ts`, `carryOriginWiring.ts`, `carrySync.ts` (`putToCarrier`), `distribute.ts` (`put`), `directDelivery.ts`, `carryRuntime.ts`, `deliveryRetry.ts` (`clearNoticesAfterPolicyAck`) | `carryOrigin.test.ts` (28), `carryPutTo.test.ts` (5, real loopback listener), `distributeCarry.test.ts` (15), `carryRuntimeOrigin.test.ts` (7). Written before the code; the red run was seen only for `carryPutTo`, `carryRuntimeOrigin` and `policyOps`, not saved for the other files | D-C38 to D-C40, D-C42. NOT built: `Retry delivery` after a restart reading the origin file (the memory `Map` stays), the notice list `stored` flag flips only by the daemon on an ack |
| 12 BUILT | `distribute.ts` (`formatDistribution`), `deliveryMachines.ts`, `policyOps.ts`, `cli.ts` (`machine status`), `carryOrigin.ts` (`originRows`, `originStatus`) | `distributeCarry.test.ts` (texts), `carryOrigin.test.ts` (rows, warnings), `policyOps.test.ts` (3), `carryCli.test.ts` (status). Not built: the Documents page (app-module, out of this batch) does not show `heldBy` yet | D-C41. The exact text of 9.3 is followed except the `[ok] not online, held for them:` header (rows keep the existing layout) |
| 13 ops integration | `distribute.ts`, `policyOpsDelivery` (P5/P6 of policy-deltas) | `carryOps.test.ts`: a `policy-op` is carried; refused by an old target stays held and shows `refused: peer-too-old` with the fix; `op-status` live reason shown as `delivered`; an expired op shows `expired` | Depends on policy-deltas P5/P6 |
| 14 audit and threat rows | `peerService`, `carrySync`, threat-model.md | `carryAudit.test.ts`: one line per round and peer, no payload bytes, rate-limit once a minute | Rows T-172 to T-180 move from Planned to Built per WP, spec updated in the same step |

Count: 10 packages to build (5 to 14), 4 already built. Irreversible cost: none (no envelope or document format change).

## 11. Verified and not verified

Read in code 2026-12-24 (confirmed, no longer inferences):

- `evictOldest` (`carry.ts`): oldest `issuedAt`, no kind rule. Protected-kind eviction was NOT there; built (D-C26).
- `admitOp` (`policyOpStore.ts:58-118`): the op id is the key: same id and same digest is `duplicate`, listed in `covered` or read by the installed base is `covered`, same id with another digest is refused `id-conflict`, past `notAfter` refused `expired`, before `notBefore` deferred `not-yet-valid`, retained count at the hard cap deferred `store-full`. Idempotence by op id holds. `Admission.ack` is true for refused (relay semantics), see D-C30.
- `deliver-document` / `carry-put` for self recorded no handled id; the set was private to the inbox loop. Fixed (D-C29).
- No daemon wired `deps.carry` before this batch (`daemonEntry.ts` had no `CarryStore`): `carry-put` was an unknown message on every real daemon.

BUILT 2026-12-24 second batch (read in code, then tests): the daemon accepts `run` frames as soon as the listener binds (`peerService.ts` `handle`), so the barrier is a wait inside `handle` for `run` only (D-C36). `discoveryService.ts` never dials on `announce`, so it was not used as a trigger (the local 30 s check reads the interfaces itself).

Still not verified:

- Whether the daemon accepts runs immediately after start (Q3), and what `discoveryService.ts` / `peerAddresses.ts` do on `announce`: not read.
- Old-build behaviour on an unknown kind is quoted from policy-deltas-candidate.md section 7, not re-verified in `directDelivery.ts`.
- MACH-171: no spec file mentions it; the generic API is untested against its needs.
- Real costs of ten-minute rounds on a laptop (U-2), idle-suspend interplay (U-1), the `PeerSession` supporting 32 consecutive frames (U-3), per-kind rules for `notice-recipients` and `self-registration` against the ack (U-4), any run on real machines (U-5): nothing measured or run.
- WP-5 to 7: unit and in-process tests only; no real daemon restart with a populated `carry.json`, no Windows/POSIX file mode check, `HandledIds` shared inside one real daemon with a real relay and a real peer not run.

Second batch (WP-8 to 10), what is NOT verified:

- No real daemon run, no two machines: every test uses in-process listeners on loopback with fake appliers, fake timers and fake connections (`carryE2e.test.ts`, `carryRuntime.test.ts`). `machine daemon` is wired (`carry: {}`) but never started with a peer in this batch.
- The real connection path of a round (`makeCarryConnect`: pinned addresses, relay record, LAN hints, 4 s bound) is not exercised by any test; the real `os.networkInterfaces()` signature and the real wake gap are not measured (U-2).
- The relay-inbox copy arriving after a carrier copy (5.1) and an old build answering `unknown-message` to `carry-put` over a real older binary are not run. A `policy-op` for an old build (WP-13) is not tested.
- A 32-document push stops at the 31st `carry-put` (limit 30 per minute): the retry is a deferred one-shot timer, never run on a real clock.
- (Closed by the third batch, in-process only:) the origin now hands documents to carriers and the daemon adopts its own copies.

Third batch (WP-11, WP-12), what is NOT verified:

- No real daemon, no two machines, no real signing command against a real peer. The fan-out is tested with fakes (`distributeCarry.test.ts`, `carryOrigin.test.ts`) and `putToCarrier` against a real loopback listener only.
- `directDeliveryFor` now registers a real fan-out for EVERY command and page path: existing tests were run one file at a time (see the final report of the batch); the full suite was not run. A command run with several unreachable peers now spends up to 3-4 s per carrier dialed (not measured on real machines).
- The daemon adopts origin copies at open and around dials, not on a timer: a document signed by the CLI while the daemon runs reaches the daemon's store at its next round (start, wake, network change, a stored document, a retry), and a signed ack that arrives through the listener closes the entry at the next adoption. `carry-origin.json` between CLI and daemon relies on the file lock and atomic writes; never run with both writing at once.
- Page paths (`commands.ts`) run in the daemon and write `carry-origin.json` from there; not run.
- Not built: `Retry delivery` from the origin file after a restart; `heldBy` on the Documents page; the notice list record is flipped to stored only by the daemon on an ack.

## 12. Product questions raised by the third batch (not decided)

1. A document for a machine nobody else can reach is kept only by this machine and printed as `offline` (today's line): should the admin be told "kept here, hand-over happens when the target returns" in the main line instead of the detail?
2. The page: show `held by` with the same words, or only a count?
3. A signing command now waits for up to 8 carriers after a failed direct delivery (3-4 s each when they are unreachable): keep, or cap the total wait per command?
