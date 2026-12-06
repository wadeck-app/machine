# Replication algorithm for peer-carried documents

**Status:** STUDY; its recommendations Q2 to Q10 (section 9) are DECIDED by decision 174 (strategy A; Q1 answered NO; Q3 waits for the install-rule check; Q9 moot). Only the `carry-put` receive path is shipped (decision 175). Evaluates the "Model" and "Convergence" parts of [peer-fallback.md](peer-fallback.md) (Part 1) on a deterministic simulator. Code: `packages/machine-core/src/replication/` (pure, no I/O, no timers, seeded PRNG only). Reproduce: `cd packages/machine-core && npx vitest run src/replication` (177 tests, a few seconds; `compare.test.ts` prints every table below).

## Not covered (read first)

- Pure simulation: no frames, no TLS, no daemon, no real signatures (an ack signature is modelled as unforgeable, a forged one is a wrong string), no relay (a relay copy is an extra arrival event).
- Policy documents with the same base: the first to arrive wins, the conflict is reported. A deterministic winner needs a rule that contradicts the literal text of hard rule 4 (open question 4). P5 is therefore complete for aliases-like documents and PARTIAL for policies.
- Clock skew: collection and acceptance use the same clock on each machine (tested with clocks 50 s apart); not property-tested.
- Revocation-driven purge by carriers is not simulated (found unsafe, finding F5).
- The signed-format changes of B and C are modelled as optional fields; nothing in `document.ts` was touched.

## 1. What the document format has today (from `document.ts`, `documentDelivery.ts`)

| Field (signed envelope v2) | Visible to a carrier | Notes |
|---|---|---|
| `kind`, `to` (UUID), `id` (16 bytes, `documentId(stable string)`), `issuedAt`, `expiresAt` (at most 30 days after `issuedAt`) | yes | `id` is a hash of a string the issuer chooses: no order, no origin |
| `payload.sealed` | no | policy `version`/`baseVersion`, aliases `serial`, registration `serial`, revocation entries are all INSIDE the seal |
| origin (signing machine), per-origin counter, parent ids | **do not exist** | the signature is the admin key, shared by every machine (decision 23) |
| addressee-signed ack | **does not exist** | `deliver-ack { id, outcome, peerNow }` today is unsigned; `carry-ack` is new |

Consequences: a carrier can order documents only by `issuedAt`; it cannot know a serial, a version or a revocation entry. The shape check is strict (unknown field = `malformed`), so any new signed field is a new envelope version (`v: 3`, new domain `machine/document/v3`), and older builds refuse it loudly (`unsupported envelope version`), exactly as decision 78 did.

## 2. Findings that change peer-fallback.md (each has a test)

| # | Finding | Evidence | Needed decision |
|---|---|---|---|
| F1 | S-1 does not work with today's pinned trust: D is unknown to A and B, so D cannot hand them anything (A refuses D's key). Nothing is installed, nothing is wrong, until C or another already-trusted holder returns. It works if a caller may present its admin-signed registration at the handshake | `scenarios.test.ts` S-1 pinned vs presented | Q1 |
| F2 | "Replace-newer per (addressee, kind), highest `issuedAt`" is unsafe: it drops one side's revocation list after a partition (revocations must be a union) and drops step 1 of a policy chain (step 2 then waits forever, base 1 never arrives) | `properties.test.ts` "where the proposal ... is unsafe" | Q2: keep every document per (addressee, kind) up to the count bound |
| F3 | Equal serial, different content (two partitions each take "previous + 1") is order-dependent today (`compareAliases` answers `same`, nothing installs). Rank rule (serial, then id) is order-independent | `applier.test.ts`, P5 | Q3 |
| F4 | The real applier already answers `waiting` (`waiting-predecessor`, not acked) when a policy base is not installed yet (`documentApply.ts:157`), so nothing is lost on the relay path (the document stays in the inbox). With carriers "not acked" means the same document is offered again at every session until its base installs; an addressee-side buffer (modelled) stops the re-delivery. A base older than the installed version stays `superseded` | `applier.test.ts` 6 orders, P2 | Q5 |
| F5 | "A carrier deletes documents for an addressee it knows revoked" is unsafe: a revocation covers serials up to N, a re-registration (serial N+1) is addressed to the same UUID and the carrier cannot see the serial | `applier.ts` model | Q10: drop that row |
| F6 | At quota, a strategy that forgets an evicted id is offered it again forever (two carriers swap the same copies, the session never settles). Evicted ids must be remembered until expiry | `simulator.test.ts` quota test (found by the busy workload, test added after) | none, implemented |
| F7 | After a merge, new machines of the two sides (E by A, F by C) are not paired: nobody signed E<->F. Someone must run a distribution after the merge | `scenarios.test.ts` partition | Q8 |
| F8 | A side cannot issue a document for a machine it never heard of (sealing needs the addressee key), so concurrent aliases only conflict at machines both sides know | partition scenario | none |
| F9 | The ack signed during a session must travel back in that session; otherwise every productive sync needs a second confirmation round | `sessionAck.test.ts` | protocol detail |

## 3. Model used (same for every strategy)

| Item | Choice |
|---|---|
| Inputs | connectivity events (wake, sleep, link, unlink), message events (who signs which kind for whom, payload fields, ttl, optional direct arrivals = relay copy) |
| When two machines synchronise | at link-up or wake between two awake, trusting machines; right after a signature (push to awake neighbours); again whenever either side's state moved since their last session (cascade to a fixpoint); a periodic tick only collects |
| Session | summary both ways (digest first for D), offer/want for C, acks then documents (at most 32 documents per session, then re-sync), acks the addressee just signed are sent back in the same session |
| Revocations | the existing grow-only catch-up (distribution.md) runs at every session, outside the strategy, not counted |
| Addressee | one applier: handled map, compare-and-set policy with pending buffer, serial rule, peer idempotence, revocation grow-only. Carriers never read `inner` |
| Replica | every machine stores every document it sees (quotas: 32 per addressee, 256, 4 MiB; evict unknown addressees first, then oldest `issuedAt`), keeps addressee-signed acks until `expiresAt` + 2 skews, never drops an unacked unexpired document except by quota (counted) |
| Trust | `none`, `pinned` (a peer must be installed by a document, today), `presented` (admin-signed registration shown at the handshake, NOT today) |

## 4. Strategies

| | A `id-set` | B `watermark` | C `dag` | D `id-set+digest` (hybrid) |
|---|---|---|---|---|
| Idea | summary = every held id + every acked id | per signing machine: contiguous watermark + sparse seqs above a hole; only held docs listed | each document and each ack names the heads known to its signer; summary = heads | A, first message is a 22-char digest of the sets; sets sent only if digests differ |
| Knowledge of an acked doc | tombstone (signed ack) until expiry | seq marked seen, signed ack kept for forwarding | ack node + doc stub until expiry | as A |
| Ack reaches | everyone (tombstones exchanged) | only holders of the doc (so replica knowledge does NOT converge: 6 distinct states after the partition scenario) | everyone (ack nodes are in the DAG) | as A |
| Approximation | exact | exact | over-approximates, so ids are offered and the peer answers what it wants | exact |
| Signed-format change | none | body: `origin`, `seq`; ack: `ref`, `iat` | body: `parents`; ack: `parents` | none |
| GC of knowledge | tombstone at expiry + 2 skews | hole closed when the lowest sparse seq is older than 30 days + 2 skews (needs `issuedAt` monotone per origin) | stub at expiry + 2 skews | as A |
| Concurrency | detected by the applier (same serial / same base) | same | same, and structurally: concurrent heads | as A |

The DAG does not give conflict detection by itself: concurrent heads say "signed without seeing each other", the applier still decides which one wins. It does give a causal order (a later document names the earlier one as parent), which the policy chain already carries in `baseVersion`.

## 5. Correctness (all four strategies, same tests)

| Property | Test | Result |
|---|---|---|
| P1 eventual delivery to every addressee reachable by a chain of meetings (temporal oracle, 60 seeds, <= 6 machines, <= 40 events) | `properties.test.ts` | pass x4 |
| P2 same final state for any permutation and duplication of arrivals; network ends in the canonical state | same | pass x4 (aliases need the rank rule, F3) |
| P3 no document installed twice, none dropped before ack or expiry | same | pass x4 |
| P4 quota never exceeded; nothing kept after every ack; after expiry only a bounded constant (B keeps its vector) | same | pass x4 |
| P5 partitions: same held state, same installed state as the canonical one, every conflict reported with every id, whatever the order | same | pass x4 (policies: first arrival wins, reported) |
| P6 revocation wins over an older peer document in any order, revocations = union of all lists | same | pass x4 |
| S-1..S-7, user story, partition A,B / C,D with E and F, hostile peer (forged ack, replay, drop), relay copy | `scenarios.test.ts` | pass x4; S-1 only with `presented` trust (F1) |
| GC safety: pruned or tombstoned never re-accepted, unacked never dropped before expiry, clocks 50 s apart | `strategies.test.ts`, `simulator.test.ts` | pass x4 |

Resurrection is harmless in any case: an acked document accepted again by a carrier is refused by the addressee (`handled`), so the worst case is wasted bytes until expiry.

## 6. Measured cost (numbers from `compare.test.ts`, 1500-byte documents, 6 machines)

Control bytes = summaries + offers + acks per synchronisation (documents excluded).

| Workload | A | B | C | D |
|---|---|---|---|---|
| W1 home, 40 events, 20 seeds: control B/sync | 501 | 414 (-17%) | 437 (-13%) | 553 (+10%) |
| W1b same, then everybody meets | 602 | 455 (-24%) | 495 (-18%) | 568 (-6%) |
| W2 busy, 200 events, about 100 docs, 5 seeds | 3181 | 978 (-69%) | 1712 (-46%) | 2504 (-21%) |
| W3 wake-up of a machine asleep 20 days with 30 docs for it (total bytes) | 72 816 | 55 250 (-24%) | 84 451 (+16%) | 73 014 (0%) |
| Idle sync after W1 / W1b / W2 / W3 (bytes) | 320 / 631 / 4846 / 6096 | 224 / 399 / 794 / 560 | 118 / 157 / 122 / 122 | 58 / 116 / 116 / 116 |
| Frames per sync (W1 / W2) | 3 / 3 | 3 / 3 | 5 / 6 | 4 / 4 |
| Documents sent, duplicate deliveries (all workloads) | equal | equal | equal | equal |
| Held documents (max per node / average per node, W2) | 30 / 5 | 30 / 5 | 30 / 5 | 30 / 5 |
| Stored bytes per node, average (W2) | 14 770 | 14 082 (-5%) | 18 671 (+26%) | 14 770 |
| Stored bytes, max one node (W3) | 63 540 | 51 791 (-18%) | 72 690 (+14%) | 63 540 |
| Extra signed bytes per document (average / max) | 0 / 0 | 57 / 58 | 45 / 163 | 0 / 0 |
| Heads announced by C at the end of W2 (average / max per node) | n/a | n/a | 1.4 / 4 | n/a |

What the optimizations buy:

- Held documents: nothing. The held set is "unacked and unexpired", the same for every strategy.
- Active syncs: B -17% to -69% of control bytes, C -13% to -46%, D between +10% and -21%. Control and document bytes are the same order of magnitude (documents 597 to 1462 B per sync, control 414 to 3181).
- Idle periodic syncs: D and C cost about 116 and 122 bytes whatever the volume, A grows with volume (320 to 6096). This is the only large saving, and D has it with 12 lines and no format change.
- Worst case (calculation, not measured): A lists about 25 bytes per id; 256 held + 2048 tombstones (`MAX_HANDLED_IDS`) is about 58 KB per summary, above the old 16 KiB frame of `deliver-document` (now 64 KiB plus 512 bytes, 2026-12-06: it fits, but Q7 stays open). A and D need a cap or paging (Q7); B and C summaries stay small.

## 7. Maintainability (lines and statements measured on the code of this study; states and invariants counted by reading it)

| | A | D | B | C |
|---|---|---|---|---|
| Strategy-specific code lines (no blank, no comment; shared base 204 not counted) | 63 | 63 + 12 | 113 | 101 (+ about 12 in the protocol driver for offer/want) |
| Control statements (if, for, while, case, ternary) | 4 | 4 + 0 | 13 | 17 |
| States of one document at one replica | 4: absent, held, acked, evicted | 4 | 5: below watermark, sparse, held, acked, hole-closed | 5: absent, held, acked (stub), evicted (stub), dangling parent |
| Invariants a maintainer must hold (besides the 3 shared: ack signature verified, one clock for accept and collect, quota order) | 2: tombstone is a full signed ack until expiry + 2 skews; evicted id announced as held | 3: A's, plus digest covers exactly held + evicted + tomb, a hostile peer can force the full exchange | 6: counter monotone and persisted (a restore from backup reuses seqs and silently drops documents), seen on doc OR ack, normalise sparse into watermark, hole closes only if `issuedAt` monotone per origin, ack carries `ref` + `iat`, acks only to peers listing the doc as held | 7: parents = heads at signing, ack is a node signed by the addressee, dangling parents tolerated, stubs outlive payloads, heads recomputed after collection, offer/want mandatory (diff over-approximates), session cap applies after the want |
| Signed-format change | no | no | yes (v3) | yes (v3) |
| Extra frames | none | digest, then sets | none | offer, want |
| Failure when wrong | extra bytes | extra bytes | silent loss of a document (counter reuse), loud only by the refusal in `ref()` | livelock if the cap is applied before the want (found and fixed in this study) |
| Spec pages touched | none | none | document format, ack frame, threat model (counter) | document format, ack frame, protocol (offer/want) |

## 8. Recommendation

1. Build A. It passes every property and scenario, needs no format change, and is the smallest code (63 lines, 2 invariants). Add the three decisions the study forced regardless of strategy: keep all documents per (addressee, kind) (F2), rank rule for equal serials (F3), addressee buffer for waiting policies (F4).
2. Add D's digest only if idle periodic cost matters: 12 lines, no format change, idle sync 5 to 6 KB down to 116 bytes at 120 documents, and it leaves A's worst case (frame size) to be solved by the cap of Q7.
3. Do not build C. It matches D on idle cost, loses to B on busy and wake-up cost, and has the most invariants plus a format change. Its one structural benefit (causal order, concurrent heads) is already in `baseVersion` and in the applier's conflict report.
4. Build B only if the volume grows enough that summaries exceed the frame cap (Q7) and a format change is acceptable; it is the smallest summary of the exact strategies, but its counter must survive a restore and its knowledge does not converge (harmless).

If the owner nevertheless picks the DAG, the signed-format change is:

| Where | Change |
|---|---|
| Document body | new `parents: string[]` (ids, sorted, at most 8; measured max 4, 163 extra bytes), envelope `v: 3`, domain `machine/document/v3`, strict shape updated; v2 documents stay valid for a transition window |
| Ack | `carry-ack { id, to, outcome, exp, parents, sig }` signed by the addressee identity key |
| Rollout | every machine must run the v3 reader before any machine signs v3 (older builds refuse loudly); the relay must be checked for its own shape rules (not checked here: poc-node is not in this repository) |
| Rule needed | what to do when heads exceed 8 (not bounded by the machine count: an unacked document stays a head until a later document names it) |

## 9. Open questions for the owner

| # | Question | Recommendation |
|---|---|---|
| 1 | ANSWERED by the user 2026-11-29: NO. An intermediary that knows both sides must carry the peer document (decision 22: registration + per-pair secret + address). May a caller present its admin-signed registration at the handshake (S-1 needs it)? Touches hard rule 1 and T-34: revocation freshness decides it | Decide before promising S-1; otherwise rewrite S-1 so that a trusted holder must return |
| 2 | Remove "replace-newer by `issuedAt`" from the bounds table (F2) | Yes: bound by count per (addressee, kind) only |
| 3 | Adopt the (serial, id) rank rule for equal serials. Verified for aliases only (`compareAliases` answers `same`); notice-recipients and self-registration are modelled the same way and NOT checked against their real install rules | Yes, a rule change, not a format change; check the two other kinds first |
| 4 | Two policies with the same base from two partitions: first arrival wins and is reported, or the higher id replaces (contradicts hard rule 4 text) | First arrival + report; the admin signs a merge version |
| 5 | Keep `waiting` (no ack) for a policy whose base is missing and add a bounded addressee buffer so carriers stop re-offering it (F4) | Yes, 8 entries, expire with the documents |
| 6 | Accept a format change (v3) for B or C | No, unless Q7 forces it |
| 7 | Cap on `carry-have`: held ids and tombstone ids (A and D) | 128 held + 128 tombstones (about 6.4 KB); the oldest tombstone dropped first (resurrection is harmless) |
| 8 | Who signs the pairing of machines enrolled on two sides of a partition | A reported gap in `machine status` plus a one-command distribution |
| 9 | Persist the origin counter and add an incarnation id (B only) | Only if B is chosen |
| 10 | Drop "carrier deletes documents for a revoked addressee" (F5) | Yes |
