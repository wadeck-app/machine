# Carriers: online machines keep documents for the offline ones

**Status:** DESIGN; WP-1 (wire frames, signed ack), WP-2 (store: inventory, tombstones, snapshot), WP-3 (round planner) and WP-4 (carrier choice) BUILT in `machine-core` (pure, 2026-12-22), nothing wired: no listener, sender, file or daemon use yet, so no behaviour changed (decision 191, threat rows T-156 to T-164). Closes the wire gaps left open by decision 175 and completes the carrier model of [peer-fallback.md](peer-fallback.md) Part 1 (decision 174, strategy A of [replication-algorithm.md](replication-algorithm.md)): those two decide WHAT a carrier is; this file decides who stores what at signing time, how it is handed over, and what the admin prints.

**User requirement (2026-12-21, angry):** `machine admin approve` printed "stored by the relay for mac-m2, pc-wfollonier" while thinkcentre and yoga6 were online. Delivery must not depend on the relay nor on the admin machine staying up ("any machine can do what the relay does", "distributed and resilient").

## PARTIAL-DELIVERY WARNING (read before building)

The admin line `held by ...` is true only when the hand-over exists. Build order in section 9 puts the admin report LAST (WP-9): printing "held by thinkcentre" before a carrier can hand the document over would be a false assurance (P-2).

## 1. Facts read in the code (2026-12-21)

| Topic | Fact |
|---|---|
| Build and seal | Every document is built by `buildDocument` (`machine-core/document.ts`): envelope `{kind, to, id, issuedAt, expiresAt, payload}`, payload sealed to the addressee identity key (decision 78), signed by the admin key (pinned). Kinds: `peer`, `policy`, `revocation`, `notice-recipients`, `self-registration`, `aliases`, `admin-key-copy`. At most 64 KiB, at most 30 days of life. Ids are `documentId(<stable string>)`: a retry builds the same id and the same dates |
| Who sends today | `put()` in `machine-cli/distribute.ts`, one call per (addressee, document), shared by the CLI, the page routes (`approveDistribute`, `deliveryRetry`, revoke, alias) and `adminRelayFree`. Order: direct `deliver-document` to the ADDRESSEE (`directDelivery.ts`, one attempt, 3 s connect, 5 s ack) then the relay inbox; no relay and unreachable = `report.offline` and the "run `machine admin distribute` later" warning |
| What the admin prints | `formatDistribution`: "N document(s) stored by the relay for M machine(s)" (the sentence of the complaint: it counts every fallback, whatever the other machines did) and `offlineLines` ("carriers are not built yet") |
| Offline machine gets documents from | the relay inbox only (inbox loop, `inboxLoop.ts`, heartbeat poll, ids installed kept in `inbox-state.json`, cap 2048) |
| Daemon-initiated sessions | None for documents. The daemon dials a peer only for the on-demand reachability probe (T-49, handshake only), notices (T-43) and `machine run/ping`. The revocation catch-up (`hello`) runs only inside a session a CLI command opened (`catchUpRevocations`, `cliNetwork.ts`, `cliPing.ts`), so peers carry revocations only when someone runs a command |
| Applier | ONE function `createDocumentApplier` (`documentApply.ts`) used by the inbox loop, `deliver-document` and the introduction session: pinned admin signature, `to` = self, kind, expiry, revoked registrations, sealed payload opened with the identity key, per-kind install rule. Statuses: `installed`, `already-installed`, `refused`, `unverified`, `deferred` (not yet valid), `waiting` (policy whose base is missing, `waiting-predecessor`), `blocked`, `unopenable`, `not-enrolled` |
| `deliver-document` | Any trusted, non-revoked peer may send it (T-47, `peerService.ts` `deliverFrame`), 30 per peer per minute, answered `deliver-ack {id, outcome, peerNow}` (UNSIGNED, but the channel authenticates the addressee) |
| `carry-put` | BUILT, receive side only: `peerService.ts` `carryPutFrame`, after the hello, 30 per peer per minute, frame at most 64 KiB + 512 B, `machine-core/carry.ts` `CarryStore` (32 per addressee, 256 and 4 MiB in all, evicted ids remembered, no purge for a revoked addressee). In memory only; `deps.carry` is not set by `machine daemon`; nothing SENDS it; it is answered by silence |
| Idempotence and order, per kind (inside the seal, the carrier cannot read it) | `peer`: idempotent by id and serials. `policy`: compare-and-set on `baseVersion`, lower version refused, missing base = `waiting`. `revocation`: grow-only union, wins over an older `peer`. `aliases`, `self-registration`: highest serial replaces (`compareAliases`, `registrationReplaces`). `notice-recipients`: replace-newer. `admin-key-copy`: stored pending by id, applied by a human |

## 2. What is already safe to carry

| Property | Why a carrier can neither read nor forge |
|---|---|
| Confidentiality | payload sealed to the addressee (ephemeral X25519, HKDF, AES-GCM, context = kind, addressee, id) |
| Integrity | admin signature over the whole body, sealed blob included: one flipped bit fails `verifyDocumentEnvelope` |
| Addressee binding | `to` is signed; only the addressee holds the key that opens the payload |
| Staleness | `expiresAt`, and the per-kind rules above, are applied by the ADDRESSEE with its own state, never by the carrier |
| Duplicates | `inbox-state.json` plus the per-kind rules: a second arrival is `already-installed` or `superseded` |

A carrier can therefore withhold, delay, replay, and learn metadata (T-128); it can do nothing else.

## 3. Design

### 3.1 Who stores what (D-C1)

- At signing time the origin (any machine holding the admin key: decision 23, 176) runs the direct delivery as today. Every document whose delivery did not end `installed` or `already-installed` because the addressee could not be reached (`unreachable`, `no-answer`, `peer-too-old`, `deferred`) becomes a CARRIED document. A document the addressee REFUSED for its content (`bad-signature`, `wrong-mode`, `install-refused`...) is never carried: it would be refused again.
- Carriers = the origin itself plus every trusted, non-revoked peer that answered the distribution (the machines it just delivered to, and any other trusted peer that completes a handshake within 3 s), minus the addressee. At most 8 (P-4).
- Each carrier receives, in ONE session, a `carry-put` for every carried document, whatever its addressee. A carrier is told nothing else.
- The relay stays an additional carrier: when the origin has a relay token the document also goes to the inbox as today, whether or not a carrier took it. Not required: with no relay the carriers are the only path.
- `admin-key-copy` is NOT carried in v1 (a copy is human-initiated, `--resend` exists, and a carrier would learn which machine holds one). One filter to remove if the owner wants it.
- Revoked addressee: no document is built for it (unchanged); the revocation document goes to the OTHER machines.

### 3.2 Where, and how much (D-C2)

- `<configDir>/carry.json`: the held documents as received (sealed, signed: not secret, mode 0600 anyway), the signed acks (3.5) and the evicted ids with their expiry. Atomic write (temp file, rename), coalesced to one write per 5 s. Separate from `inbox-state.json`, policy and identity files.
- Bounds unchanged from decision 174: 32 per addressee, 256 documents, 4 MiB, 64 KiB each, life at most `expiresAt` (30 days). Acks: 256 kept until their document expires + 2 skews. Evicted ids: 1024.
- Load verifies every document again with `checkCarriedDocument` (a file edited by a same-user process loses the edited documents): an invalid entry is dropped and counted, never silently: `[warn] carry.json: N document(s) dropped (cause), fix: nothing to do, the document is served by the other carriers or the relay`. An unreadable file is moved to `carry.json.bad` and named; the daemon still starts with an empty store.
- Sweep of expired documents at every session and every hour.

### 3.3 Hand-over (D-C3)

A hand-over runs inside an authenticated session, after `hello` AND after the revocation catch-up of that session converged (a revoked peer is closed before any carry frame). Whoever dials runs it; ONE session serves both directions because the dialer drives it.

| Step | Frame | Notes |
|---|---|---|
| 1 | dialer sends `carry-have { held: id[<=128], acks: SignedAck[<=128] }` | ids of the documents it holds and the signed acks it holds (strategy A, tombstones); the listener answers with its own `carry-have` |
| 2 | each side drops what an ack covers (3.5) | |
| 3 | dialer pushes what the listener lacks, at most 32 per session | for a document whose `to` is the LISTENER: existing `deliver-document` (applier runs at once, `deliver-ack` outcome); for any other addressee: `carry-put`, answered by `carry-stored { id, status }` (new, replaces silence) |
| 4 | dialer pulls what it lacks, at most 32, its own addressee first | new `carry-want { id }`, answered by `carry-doc { document }` or `refused`; a document for the dialer goes through the applier, any other is stored |
| 5 | the addressee side signs `carry-ack` for each `installed`, `already-installed` or `superseded` outcome and sends it in the same session | a carrier that handed the document over drops its own copy on the `deliver-ack` it just read, without waiting |

- Both sides run the same code, so after any session the pair holds the union (bounded) and the addressee has what its peer held for it.
- `waiting` (policy whose base is missing) and `deferred` are NOT acked: the document stays held, and the addressee buffers up to 8 waiting policies (Q5 of decision 174) so it is not re-offered in a loop.
- `refused` is NEVER acked (3.5).
- A `carry-have` with more than the caps is refused (`bad-carry`); a peer that never sends it is simply not a carrier for the session.

### 3.4 Who dials (D-C4, reversible, the missing trigger)

Documents move only when two machines meet, and the daemon opens no session by itself today. New: a pure scheduler (`machine-core`, clock and random injected) decides, the daemon performs.

| Trigger | Action |
|---|---|
| daemon start, resume from sleep (a jump of the monotonic clock), first LAN `announce` heard from a peer | one round now: dial every trusted non-revoked peer with a known address, one at a time, 3 s each |
| periodic | every 10 minutes with 20 percent jitter, only when this machine holds a document for someone or has never completed a round since start |
| a peer unreachable | back off per peer: 5, 10, 20, 40 minutes, then 60 |
| after every signing by this machine | the fan-out of 3.1 |

- Never a wake-on-LAN packet (T-164, hard rule of decision 62: the caller asks). At most one dial per peer per 5 minutes. A setting `carry-sync.json` (local file) turns the periodic round off; `machine status` says so.
- A round writes ONE audit line per peer (`carry-synced`: peer, sent, received, dropped counts), never a payload.

### 3.5 Verification, acknowledgement, garbage collection (D-C5)

- The addressee verifies a handed-over document with the SAME applier as the inbox loop (no new trust): admin signature, `to`, kind, id, expiry, per-kind rules. A carrier may also check the envelope (3.2) but never the payload.
- `carry-ack { id, to, outcome, exp, sig }`: `sig` = Ed25519 identity key of the addressee over canonical JSON of `{v:1, id, to, outcome, exp}` with domain `machine/carry-ack/v1` (`exp` = the document `expiresAt`). Carriers verify it against the registration they hold for `to`; an ack for an addressee they do not know cannot be verified and is ignored (the copy stays until expiry). Closes the open item of decision 175 and T-127.
- Only a document the addressee VERIFIED is acked (`installed`, `already-installed`, `superseded`). An ack for a refused id is never produced: a tampered copy must not make carriers drop the genuine one.
- A carrier drops a copy on: a verified ack, expiry (+30 s skew), quota eviction. It does NOT drop on "a newer document of the same kind": serials and versions are inside the seal (replication-algorithm.md F2), and `issuedAt` order is unsafe for policies and revocations. Growth is bounded by the 32-per-addressee cap instead.
- Acks are kept and exchanged until the document expires, so a resurrected copy is dropped again (harmless in any case: the addressee refuses it, `handled` and the per-kind rules).

### 3.6 Ordering, replay, revoked machines (D-C6)

- Arrival order does not matter: the addressee's applier gives the same final state for any order (replication-algorithm.md P2, scenarios S-1 to S-7).
- A stale or replayed document is a no-op: lower policy version refused, revocations only grow, serials only rise, an id already handled is `already-installed`. After 2048 newer handled ids an old id is re-evaluated by the per-kind rules, not by the id (same as the relay today).
- A revoked machine: its sessions are refused by every peer that learned the revocation, so nothing is handed to it and no document is pushed to it. Carriers keep documents addressed to it until expiry (no purge: a later re-registration has a higher serial hidden in the seal, F5). It is never chosen as a carrier and gets no `carry-put`.

### 3.7 What the admin prints (D-C7)

One line per machine that did not take the document directly, naming WHO holds it:

```
[ok] approval of yoga6 delivered to thinkcentre, midgard2 (direct)
[ok] not online, held for them:
       mac-m2           held by thinkcentre, midgard2, this machine
       pc-wfollonier    held by thinkcentre, midgard2, this machine and the relay
[warn] mac-m2 is held by 1 machine only (this machine): run `machine admin distribute mac-m2` when another machine is online
```

- A carrier is named only when it answered `carry-stored`; a carrier that refused or timed out is named with the cause (full, too old, rate limited).
- Zero carriers and no relay: today's `[warn] offline, not told yet` line, with the same retry command.
- "this machine" is a carrier because the origin stores its own copy: it replaces the memory-only `Retry delivery` buffer, so the document survives a daemon restart.
- `machine status` and the Documents page (documents-tracking.md `via: { carrier }` plug-in) show, per offline machine: documents pending, held by whom, oldest expiry. A machine that reports `installed` makes the line disappear.
- The page and the CLI print from the same `formatDistribution` (parity rule): ONE change in `put()` serves approve, allow, revoke, alias, rename, retry.

## 4. Threats

Existing rows still apply: T-122 (flood), T-123 (disk), T-124 (tamper), T-125 (replay), T-126 (withhold), T-127 (ack, wire now specified here), T-128 (metadata), T-129 (frame before handshake), T-130 (no purge). New rows are in [threat-model.md](threat-model.md) T-156 to T-164; summary:

| Row | Concern | Control |
|---|---|---|
| T-156 | carrier tampers or withholds | sealed and signed; several carriers (up to 8) plus the relay; the admin sees how many hold it |
| T-157 | storage exhaustion | caps (3.2), only trusted non-revoked peers, only admin-signed documents, one-file load re-verification |
| T-158 | replay of old documents | applier rules, persisted store re-verified, acks, expiry |
| T-159 | revoked machine as carrier | closed before any carry frame; never chosen; harmless copies |
| T-160 | metadata: who is offline | accepted extension of AR-4/T-128, to the user's own machines |
| T-161 | a carrier that is the revoked machine | hello and revocation merge before carry; it cannot forge; withholding covered by T-156 |
| T-162 | forged or early ack | signature domain, verified registration, no ack for refusals |
| T-163 | new parse surface | new frames only after hello and merged revocations, fixed fields, bounded, rate limited |
| T-164 | daemon-initiated dialing | per-peer interval and backoff, no wake, address rules of T-33, off switch |

## 5. Hard rules check

| Rule | Check |
|---|---|
| 1 listener parses nothing before authentication | No new listener, no new exception. Every new frame (`carry-have`, `carry-want`, `carry-doc`, `carry-ack`, `carry-stored`) is read inside an authenticated session after the `hello` and the revocation merge, fixed fields, bounded. The new dialer is OUTBOUND (precedent: notices, T-43) |
| 2 local token never authorizes a peer | Unchanged: carry frames are authorized by the session identity and the admin signature only |
| 3 no free command on the wire | No command or request is added; documents are data |
| 4 widening needs the admin signature | A carried document installs only through the applier after its admin signature; carrying and handing over grant nothing; the ack, the store and the schedule are not rights |
| 5 relay never trusted | Unchanged; the relay becomes optional, never required |
| 7 daemon not elevated, no remote quit | No frame restarts or quits the daemon; the dialer is a daemon timer |
| 8 no secret in logs | Audit lines carry uuids, kinds, ids, counts, outcomes; `carry.json` holds sealed documents and signed acks only; tests grep the audit and the `[warn]` lines for payload bytes |
| 9, 10 | No command is run; T-156 to T-164 are `Planned`, none `Open` (rule 10 holds) |
| 11 nothing readable by the relay or a carrier | Documents are sealed to the addressee before they leave the origin: a carrier holds exactly what the relay holds |

## 6. Decisions taken here (reversible, logged; irreversible ones: section 10)

| # | Decision |
|---|---|
| D-C1 | carriers = origin + every answering trusted peer, max 8; relay still added when configured |
| D-C2 | persisted `carry.json`, bounds of decision 174, re-verified at load |
| D-C3 | hand-over via `carry-have`, `deliver-document` for the addressee, `carry-put`/`carry-want`/`carry-doc` otherwise, at most 32 per session |
| D-C4 | daemon rounds: start, resume, announce, 10 min, backoff, no wake |
| D-C5 | signed `carry-ack`, domain `machine/carry-ack/v1`; no GC by "newer of the same kind" |
| D-C6 | no purge for a revoked addressee, never a carrier |
| D-C7 | `held by` report; same function for CLI and page |
| D-C8 | `admin-key-copy` not carried in v1 |
| D-C9 | `carry-put` answered by `carry-stored` (the silent answer of decision 175 cannot feed the report) |

## 7. Compatibility

An older build answers `unknown-message` to every new frame: the sender names it (`machine cli update on <m>`), treats it as no carrier and still uses the relay inbox. An older admin machine keeps printing "stored by the relay" (cosmetic). No envelope change (no v3): the format stays as decision 174 decided.

## 8. Test strategy (TDD, P-7, the pure core first)

Every row of section 9 is a failing test first, saved red. The scenario tests reuse the simulator of `replication/` (strategy A) as the oracle: the real planner must produce the same held and installed state on the same seeds. No real network, no stress run; the e2e tests use in-process daemons with a controllable clock and isolated config dirs and ports.

## 9. Work packages

| WP | Where | Tests (file: test name) | Notes |
|---|---|---|---|
| 1 wire and ack (BUILT) | `machine-core/carryWire.ts`, `carryAck.ts` | `carryWire.test.ts`: parses `carry-have` with 128+128, refuses 129, refuses unknown field, refuses a frame over the cap; `carryAck.test.ts`: ack by the addressee verifies, another id/to/outcome/exp fails, a wrong signer fails, outcome `refused` cannot be built, an ack for an unknown addressee is "unverifiable", never "accepted" | Frames in P-2 form: refusal names cause and fix |
| 2 store (BUILT) | `machine-core/carry.ts` (extend) | `carryStore.test.ts`: inventory is capped 128/128, ack from a wrong signer is ignored, a verified ack drops the copy and keeps a tombstone until expiry, a tombstoned id is not stored again, `serialize` then `restore` re-verifies every document and drops a tampered one with its count, a document for a revoked addressee is held but never offered | Pure, no I/O |
| 3 planner (BUILT) | `machine-core/carryRound.ts` | `carryRound.test.ts`: pushes at most 32, addressee-self first, never to a revoked peer; `carryReplication.test.ts`: planner equals strategy A on 60 seeds (S-1 to S-7, partition, hostile peer) | Oracle: `replication/strategyIdSet.ts`; see 9.2 |
| 4 carrier choice (BUILT) | `machine-core/carryPlan.ts` | `carryPlan.test.ts`: addressee is never its own carrier, a revoked machine is never chosen, at most 8, `admin-key-copy` filtered, a content refusal is not carried, an unreachable addressee is, zero carriers is reported as zero | Feeds WP-9; see 9.2 |
| 5 persistence | `machine-cli/carryFile.ts` | `carryFile.test.ts`: write is atomic, coalesced, mode 0600 on POSIX, a corrupt file is moved to `.bad` and named, a damaged document is dropped with the warning text, daemon starts empty | Wires `deps.carry` in `daemonEntry.ts` |
| 6 listener | `machine-cli/peerService.ts` | `carryFrames.test.ts`: `carry-have` before the hello refused, carry frames refused before the revocation merge, from a revoked peer the session is closed, unknown field refused, over 128 ids refused, 30 per minute then `rate-limited` audited once, `carry-put` answered `carry-stored`, `carry-want` of an unknown id refused | Same shape as the `carry-put` tests |
| 7 round client | `machine-cli/carrySync.ts` | `carryE2e.test.ts`: A signs, B offline, carriers C and D; B connects to C, installs, signs the ack, C drops, D drops when it meets B; the same with NO relay; with a relay that drops the inbox; a revoked carrier is refused; a tampered copy is refused and not acked; waiting policy is not acked; relay copy arrives later as `already-installed` | Uses `createDocumentApplier` |
| 8 scheduler | `machine-core/carrySchedule.ts`, daemon timer | `carrySchedule.test.ts`: round at start, at resume, on announce; one dial per peer per 5 min; backoff 5 to 60; periodic round only with something held; never calls the wake path; off switch honoured; revoked peer never dialed | Fake clock and random |
| 9 admin report | `machine-cli/distribute.ts`, `adminRelayFree` | `distributeCarry.test.ts`: two online carriers print `mac-m2   held by thinkcentre, yoga6` (exact text), relay adds `and the relay`, one carrier prints the `[warn]`, none and no relay prints the old offline line, a refused carrier is named with the cause, CLI and page routes print the same text; `deliveryRetry.test.ts`: a retry after a daemon restart still finds the held copy | LAST, only with WP-7 |
| 10 status | `machine status`, documents ledger | `carryStatus.test.ts`: held for others, per machine, oldest expiry; the line disappears after the addressee's ack; `via carrier` shown in the Documents ledger | documents-tracking.md plug-in |
| 11 audit | `peerService`, `carrySync` | `carryAudit.test.ts`: one line per round and per peer, none carries payload bytes, rate-limit lines once a minute | Hard rule 8 |
| 12 docs | threat model | rows T-156 to T-164 already written; update to "Built" per WP | Spec follows the code in the same step |

### 9.1 Wire details fixed by WP-1 and WP-2 (2026-12-22)

- `carry-have { held: id[<=128], acks: CarryAck[<=128] }`, `carry-want { id }`, `carry-doc { document }`, `carry-stored { id, status: stored|duplicate|refused, reason?, message? }` (reason up to 64 and message up to 512 characters, both required for `refused`, forbidden otherwise), `carry-ack { acks: CarryAck[1..128] }` (the signed acks of step 5; the same `CarryAck` objects also travel in `carry-have`). Every frame at most 64 KiB + 512 B, size checked before the fields, no unknown field, no duplicate id in `held`. `carry-put` is unchanged.
- `CarryAck { v: 1, id, to, outcome, exp, sig }`; `sig` = identity-key signature of canonical `{v, id, to, outcome, exp}` under `machine/carry-ack/v1`. Verdicts: `verified`, `unverifiable` (no registration for `to`), `invalid`; a refusal outcome can neither be built nor parsed.
- Tombstones are keyed by (addressee, id): an ack drops only the copy held for the SAME addressee, and one addressee's ack never shadows or blocks another addressee's document with the same id (an addressee signs for any id it saw). A tombstoned document is refused by `put` with reason `acked`. A copy for a revoked addressee (`isRevokedAddressee`) is held, never offered, listed in the inventory or served to `carry-want`. Inventory = the 128 most recent offerable documents (by `issuedAt`) and the 128 most recent acks.
- `serialize()` gives `{ documents, acks, evicted: [id, expiresAt][] }`; `restore(data, ctx, identityKeyOf)` re-verifies everything (acks first, so an acked document is not restored), returns `{ documents, acks, dropped, causes }` and throws on a non-snapshot (the caller moves the file to `carry.json.bad`). Evicted ids are capped at 1024, acks at 256.

### 9.2 Planner and carrier choice, as built (WP-3, WP-4, 2026-12-22)

- `planCarryRound({ store, peer, isRevokedPeer, theirHave, identityKeyOf })`: a revoked peer gives `refused` (`revoked-peer`, nothing planned). Otherwise it applies the peer acks to the store (the only mutation; unverifiable, invalid and expired acks are listed with their message, known ones counted), then returns `push` (at most 32: the peer's own documents as `deliver-document`, the others as `carry-put`) and `want` (at most 32 ids), each with a `truncated` flag.
- Push order: documents addressed to the peer, then oldest `issuedAt`, then id. Not pushed: ids the peer lists, documents covered by a peer ack for the same (addressee, id), documents of a revoked addressee (the store never offers them). Want: ids the peer listed, in its order, that are neither held, acked, nor evicted here.
- `carryHaveFor(store, peer)` builds our `carry-have` with the documents addressed to the peer FIRST: the dialer cannot read an addressee from an id, so "own addressee first" in step 4 is the listener's ordering.
- `selectPush` and `selectWant` are the pure selections; the oracle test plugs `selectPush` into the simulator in place of the diff of strategy A and requires the same held, installed, handled and sent counts on 60 random timelines, 60 converging timelines and the scenarios S-1, S-3, S-4, S-5, partition.
- `chooseCarriers({ origin, documents, candidates, isTrusted, isRevoked })`: eligible = answered (`delivery` or `handshake`), trusted, not revoked, not the origin, not the addressee of that document. Order: `delivery` before `handshake`, then uuid; at most 8 PEERS, and the origin keeps its own copy in addition (decision of this step: the cap of 8 counts peers, so `held by` can name 9 machines). Result per document: `carried` (`peers`, `origin`, `holders`, `noPeer`, `message`) or `skipped` (`delivered`, `refused`, `not-carried-kind`, `revoked-addressee`, with message). Carried outcomes: `unreachable`, `no-answer`, `peer-too-old`, `deferred`; any other unknown outcome counts as a content refusal and is reported, not carried.
- Not covered by name: `replication/scenarios.ts` has no function for S-2, S-6 and S-7, so the oracle compares only the scenarios listed above plus the random timelines (not verified that these reproduce S-2, S-6, S-7). Step 5 (which applier status makes an ack) stays with WP-7.

## 10. Unknowns and open questions

Decided by me (reversible, logged in section 6): everything else.

Unknown, to verify before building (not security decisions):

| # | Unknown | How |
|---|---|---|
| U-1 | A carry round or a `carry-synced` audit line may count as activity for `machine install idle-suspend` (it reads the audit log and the connections) and keep a box awake | read `idleDecision` and the script's anchors; add a test that a carry session is not activity; do NOT run it on a real box without asking |
| U-2 | A laptop on battery or a phone-hotspot link: ten-minute rounds may be unwelcome | the off switch exists; the real cost is measured only with the user's approval (no benchmark) |
| U-3 | The `PeerSession` of the daemon-side dialer supports several request/answer pairs after `hello` (`cliNetwork.ts` does it for `run`); the dialer reuses `connectToPeer`, not verified for 32 consecutive frames | unit test with a fake session first |
| U-4 | Per-kind install rules for `notice-recipients` and `self-registration` against the (serial, id) rank rule (Q3 of decision 174) are still unchecked: a duplicate of equal serial may be `same` and not acked | read both installers; until then they are acked as `already-installed` only |
| U-5 | No behaviour verified on a real network or on the four real machines | run the e2e on isolated dirs first; a real run needs the user's go |

Irreversible or security questions for the owner: none new. Two are inherited and stay as decided in 174: a carrier learns the pending map of the other machines (T-160, extension of AR-4/T-128 to the user's own machines), and a machine offline more than 30 days still needs `machine admin distribute` (an expiry longer than 30 days needs a v3 envelope, refused in decision 174).
