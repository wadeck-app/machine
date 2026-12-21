# Relay as fallback: peers carry documents and addresses

**Status:** Part 1 DECIDED (decisions 118, 174), except "Address hints between peers" which stays PROPOSED. Built so far: the `carry-put` receive path and the bounded store only (decision 175 lists the wire details still open: `carry-have`, `carry-ack`, hand-over replies, persistence, sender side). Part 2 is WANTED by the user (2026-12-05: "the goal is precisely to avoid the relay for EVERYTHING"), designed in [relay-free.md](relay-free.md) (decisions 144 to 149 and 152, rewritten 2026-12-06 as ONE mode), which answers the 8 questions below.
**Idea (user, 2026-11-29):** the relay is used only when the machines already known cannot be reached. If one machine of the network is known and reachable, the network works without the relay.

Signing-time storage, the hand-over wire (closes decision 175), who dials, ack and the admin report: [carriers.md](carriers.md) (decision 191).

Replication algorithm study (strategies compared, measured cost, findings F1-F9, open questions): [replication-algorithm.md](replication-algorithm.md).

Builds on: decision 33 (direct machine-to-machine), decision 86 (`deliver-document`), decisions 115-117 (rename, network aliases), revocation catch-up (distribution.md, "Revocation reach"), hard rules 1, 4, 5, 11 (threat-model.md).

## What exists today (facts)

| Topic | Fact |
|---|---|
| Direct delivery | The admin machine hands a sealed, admin-signed document to its addressee over the mutual TLS channel; any failure falls back to the relay inbox (distribution.md, "Direct delivery first"; `deliverFrame`, `peerService.ts:839`). Only the ADMIN machine sends, only to the ADDRESSEE. |
| Revocation catch-up | `hello` / `revocations` frames after the handshake, grow-only merge, 30 exchanges per peer per minute (`revocationFrame`, `peerService.ts:374-431`; `MAX_CATCHUPS_PER_MINUTE` in `revocationSync.ts`). Peers already carry revocations for each other, relay-free. |
| Offline machine | Gets its documents only from the relay inbox (256 documents, 64 KiB each, 4 MiB in all, 30 days). If the relay or the admin machine is gone, nothing reaches it. |
| Addresses | Each machine signs its address record (identity key, counter) and publishes it on the relay; peers verify it (T-33). A peer never hands another peer's address. |

## Part 1. Offline delivery and address exchange between peers

### Decision (DECIDED, decision 174)

Any trusted, non-revoked peer MAY act as a carrier (a replica, see "Model" below): it keeps documents it cannot use itself, and hands them to their addressee or to another carrier when it meets them. A carrier gets no authority: it moves bytes that stand on the admin signature and are sealed to the addressee.

### Model (user requirement, 2026-11-29): every node is a replica, only the addressee decides what it has received

- Every trusted peer stores every admin-signed document it sees, whatever the addressee (within the bounds below), and offers it to anyone it meets. Not only the admin machine, not only after a failed direct delivery.
- Only the addressee knows what it installed (its `inbox-state.json`). A carrier's knowledge of that is a hint that saves bandwidth, never a decision.
- Arrival order is not guaranteed and must not matter: the final state of an addressee is the same for every order of arrival (policy version, revocations grow only and win, aliases and self-registration by serial, `peer` documents idempotent by id). A property test shuffles the arrivals.
- Introduction is a role, not a place (user, 2026-11-29): today the relay introduces machines (their addresses, their inbox), but any machine of the network can play that role for two machines it knows. An introducer hands each side the other's signed address record (D's record is signed by D's identity key and counter, T-33) together with the carried `peer` document (registration + per-pair secret, sealed). The relay is one introducer among others, the only one that is always up.
- Approval can happen on any machine that holds the admin key (decision 23): that machine is the origin of the documents of that approval and nothing else makes it special afterwards.

### Convergence by inventory exchange (replaces "carry-pull for these machines")

- After `hello`, each side sends `carry-have`: per addressee uuid the ids it holds and the ids it knows installed (bounded lists). The other side answers with `carry-put` for what the first lacks, for the first side itself (it is the addressee: priority) and for addressees the first side may carry.
- Installed hints are `carry-ack { id, to, outcome }` signed with the identity key of the addressee: a hostile peer cannot make carriers drop a document early. A carrier that sees an ack deletes its copy and forwards the ack like a document.
- A carrier stores a document for an addressee it does not know yet (D enrolled while it slept): the check is the admin signature, `to` shape, expiry and size, not its directory. Documents for unknown addressees are evicted first when the quota is full. Delivery to that addressee still waits for the carrier to learn the addressee's address (peer document or address hint).

### Scenarios (each is a test with in-process daemons and a controllable clock; no relay unless stated)

| # | Story | Expected end state |
|---|---|---|
| S-1 | A, B, C known. C asleep. A and B sleep. C wakes. D enrolls through C, C approves (documents for A, B, D). C sleeps. A wakes, then B wakes; A and B never meet C again | An intermediary that knows both sides is required (user, 2026-11-29): a registration signed by the admin is not enough to talk (decision 22 also needs the per-pair secret, which reaches A only inside the sealed `peer` document, and A has no address for D). So: D can talk to A only AFTER A installed the `peer` document about D, carried by C or by any carrier that met C (B, for instance). Until then A and D cannot connect and nothing is lost. The handshake never accepts an unknown machine (hard rule 1, T-34 untouched) |
| S-2 | S-1 with B waking BEFORE A (A asleep, C asleep) | B has nothing until it meets A or C; B converges when A wakes. No document is lost, no wrong state in between |
| S-3 | S-1, then C revokes D while A is asleep, B awake with a stale `peer` document for D | Revocation wins over the older peer document whatever the order (B installs both in any order: revoked) |
| S-4 | Same document reaches A directly, through B and through the relay inbox | Installed once, the two others are `already-installed`; carriers delete after the signed ack |
| S-5 | A hostile peer replays an old policy, drops documents, forges an ack | Old policy refused by version, dropped documents arrive from another carrier or the relay, a forged ack is rejected (identity signature) |
| S-6 | No relay configured at all, S-1 | Same end state as S-1 |
| S-7 | Property test: any permutation and duplication of the arrivals of S-1 and S-3 | Same final state for every addressee |

### Delivery through a carrier

- New frames after the existing `hello` (same session rules: after the handshake and pair proof, one parse path, strict fields, fixed messages):
  - `carry-have`: the inventory described in "Convergence" above (replaces a pull by addressee).
  - `carry-put { document }`: "keep this for `to`". Sent by whoever holds it: the origin of the approval (in addition to the relay inbox, never instead when a relay is configured) or any carrier.
  - `carry-ack { id, to, outcome }`: signed by the addressee identity key, so every carrier of that id can delete it.
- The addressee applies the document with the shared applier (`createDocumentApplier`, the code of the inbox loop and of `deliver-document`): pinned admin key, `to`, expiry, kind, id, replace-newer rules of decisions 44, 116. Nothing new is trusted.
- A carrier stores a document only after the same shape and signature checks (admin key, `to` well-formed, `expiresAt` not passed, at most 30 days of life). It cannot open `sealed`, so it cannot check the payload: that stays the addressee's job.
- Same id as the relay copy: the addressee's `inbox-state.json` makes the second arrival `already-installed`, and a re-delivery is harmless (revocations only grow, policies need a higher version).

### What a carrier can and cannot do

| Can | Cannot |
|---|---|
| Read who the document is for, its kind, id, dates, size (same metadata as the relay, T-25) | Read the payload (sealed to the addressee, decision 78) |
| Drop, delay, replay a document; hand it to another carrier | Forge or alter one (admin signature over the body; any bit change fails) |
| Hold a document past the point where it was replaced | Make it install past `expiresAt` or over a newer version (client-side rules) |
| Fill its own disk quota with documents for others (bounded below) | Widen a right: no right is created by a carrier (hard rule 4) |
| Learn which peers it meets and when (it is one end of the channel) | Skip the pinned-key, pair-proof and revocation checks of the channel |

### What is bounded (DECIDED, decision 174)

| Bound | Value | Why |
|---|---|---|
| Documents per addressee | 32 | one inbox of a few machines never needs more; relay holds 256 |
| Documents held in total | 256, 4 MiB | a laptop is not a mailbox (P-4) |
| Size of one document | 64 KiB (the relay cap) | a document that fits the relay fits a carrier |
| Life | `expiresAt`, at most 30 days from `storedAt` | same as the relay |
| Addressees | any uuid on a validly signed document; unknown addressees are evicted first; a document for an addressee the carrier knows as revoked is deleted | a machine enrolled while the carrier slept must still be served (S-1) |
| Bound per kind | per (addressee, kind) keep at most N documents by count, oldest `issuedAt` evicted first; NO replace-newer by `issuedAt` (unsafe: policy version, serials and revocation entries are inside the seal and a carrier cannot order them; see replication-algorithm.md F2) | a carrier sees only the envelope; revocation lists already carry the whole set |
| `carry-put` rate | 30 per peer per minute, audited once per minute when hit (same shape as `MAX_DELIVERS_PER_MINUTE`) | flood guard, T-34 |
| Handover | at most 32 documents per `carry-have` answer, one inventory and one handover per session | no loop between two carriers |
| Drop on proof | carrier deletes a document when the addressee acks it (or any peer proves the id was installed) or when it expires | storage does not grow with time |

### Address hints between peers (PROPOSED, not decided: the residual below needs the owner)

- A peer may hand over the address records it holds for other machines (existing signed record format, `addressRecord.ts`): the receiver verifies signature and counter exactly as for a relay record (T-33), keeps the highest counter, and tries the addresses in the usual order. This is strictly better than an unsigned hint and needs no new trust.
- Unsigned hints (`host:port` only, from a peer that holds no signed record, e.g. an address it just connected from) are accepted too, because connections are mutual TLS with pinned keys: a wrong address can only fail or slow the call, never reach the wrong machine. Rules: tried only after every signed address failed, at most 2 per attempt and 8 kept per machine, 7-day life, never replace a signed record, the destination rules of T-33 apply (no loopback, unspecified, link-local), and the result of each try is printed.
- Residual: a hostile peer (stolen identity key) can aim the caller's ClientHello and client certificate at an address of its choice (T-33 limit 2) and make the caller probe a third host. Bounded by the 2-per-attempt cap and the 3 s timeout; accepted only if the user agrees (open question 1 below).

### Residual risks

| Risk | Handling |
|---|---|
| A carrier holds a stale document for 30 days | Client-side version rules make it harmless; it can delay convergence only |
| Convergence needs a meeting: two machines never online together with a carrier still wait for the relay | Stated, not hidden: `machine status` names documents held for others and for how long |
| Metadata: a carrier learns who is addressed and when | Same disclosure as the relay inbox (T-25), now to the user's own machines |
| A stolen identity key becomes a carrier (it can store and drop) | A revoked machine's sessions are closed (carriers do not purge its documents: a later re-registration has a higher serial hidden in the seal, F5); a thief of a live machine can only delay |
| Disk quota abuse | Bounds above; storage is separate from `inbox-state.json` and never touches policy or identity files |
| Hard rule 1 (parser surface) | New frames parsed only after the full handshake, fixed fields, no allocation proportional to input beyond the 64 KiB cap; a new threat row (T-76, to write with the code) |
| Old builds | `unknown-message`, the sender falls back to the relay inbox (as decision 86) |

### Test plan (TDD, P-7)

- machine-core, pure: shape and signature check of a carried document; replace-newer per (addressee, kind); every bound (count, size, total, expiry, unknown addressee, revoked addressee); unsigned hint rules; a carried document opens only for its addressee.
- Negative: altered body, wrong admin key, `to` not this addressee, expired, version 1 plaintext envelope, id not canonical, duplicate id with other bytes, flood past the rate limit, oversized frame, `carry-have` before `hello`, forged or unsigned `carry-ack`.
- The scenarios S-1 to S-7 above, plus: two real in-process daemons plus a third as carrier: A signs, B offline, A hands to carrier C, B connects to C and installs; B acks and C deletes; the relay copy then arrives as `already-installed`.
- Same, with no relay configured (the relay-free path), and with a relay that lies (drops the inbox): convergence still happens.
- Revocation: a carried revocation installs, closes sessions (carriers keep the documents of a revoked addressee until expiry, F5).
- Audit: each `carry-put`, hand-over, drop and refusal writes one line, never a payload.
- `npm run test:relay` unchanged: the relay path must still pass with the carrier code present.

### What the relay still does

| Task | Why a peer cannot take it over |
|---|---|
| Enrollment of a NEW machine (candidacy, approval, 25-digit code, device login, token) | Part 2, now designed in relay-free.md: the new machine dials any trusted machine, which plays the relay's candidacy role; a typed introduction key authenticates the channel, the security code stays the one comparison |
| First address of a machine nobody knows yet, and address changes when no peer is reachable | A hint needs one reachable peer to start from |
| Presence and heartbeats for machines that share no peer | There is no gossip in this design |
| Inbox for machines that no carrier will meet within 30 days | The relay is always up; carriers are not |
| Token scopes and the control plane (`machine`, `machine-admin`, full access) | Authorization of the relay itself, not of the network |
| NAT and distant networks: it only introduces; it still never carries commands (decision 33) | Out of this page; see connectivity.md (S5, S6) |

## Part 2. Enrollment of a new machine through an existing peer, without the relay

**WANTED by the user, designed in [relay-free.md](relay-free.md)** (the 8 questions are answered by its single mode; the recommendations in the last column are superseded where they differ, notably question 4: no courier, the introducer is the approver). The analysis below is kept as the reason the design is separate.

Why it needs its own threat model: today the relay hosts the candidacy, the token gate and the rate limits, and the admin reads candidacies over an authenticated, scoped API. Without it, every peer becomes a pre-trust entry point: an unauthenticated party must be able to reach a peer and post a candidacy BEFORE any key is pinned, which breaks hard rule 1 (nothing parsed before the handshake) and the premise of T-34 (the listener answers nothing to an unknown caller). The existing controls (device-login code, `machine` token, 5 starts per 10 minutes per address, 5 wrong codes deny) are relay code and do not exist on a peer.

### Open questions

| # | Question | Why it matters | Options (what they do) | Recommendation |
|---|---|---|---|---|
| 1 | Where does a candidacy enter a peer? | Today the peer listener refuses unknown keys during the TLS handshake; a candidacy needs an unpinned caller | A: a second listener or mode accepting any key, only for candidacies (new unauthenticated surface on every machine). B: the existing listener accepts an unknown key but speaks only `candidacy` (breaks rule 1 and the pinned-key check). C: the candidate is introduced out of band (file, QR, typed code) and connects as a pinned guest | C if anything; A and B widen T-34 for the whole network |
| 2 | What replaces token and rate limiting? | Today a flood costs the relay, with no peer to harm | A: enrollment window opened by the admin on ONE machine, closed after one candidacy or N minutes. B: single-use secret presented by the candidate. C: no limit (not acceptable). | A plus B: the surface exists only while a human asked for it |
| 3 | How does the 25-digit security code work without the relay? | The relay today only carries the candidacy; the comparison is human, but the swap detection assumes the admin machine receives the true candidate key | A: unchanged (both ends compute from both keys; the peer is the transport, same as the relay). B: add a secret known to both before the candidacy | A holds because the code covers both keys, but it must be re-examined with the peer in the relay's place (T-05) |
| 4 | Who may approve: any peer, or only a machine holding the admin key? | A peer without the admin key can only forward; with it (decision 23: every machine has it) any machine can sign | A: only forward to an admin machine, signature there. B: sign where the candidate connects | A: the peer is a courier; the signature stays a human act (P-5) |
| 5 | Is the candidacy confidentiality needed? | The relay sees host name, address, IP (T-25); a peer would too | Keep as is (candidacies stay unsealed because no key exists yet); or seal to the admin key from the first message | Seal to the admin key where the candidate already holds the public key |
| 6 | Revocation of a bad enrollment | Today the admin revokes after a code mismatch | Same flow; the question is whether a peer that forwarded the candidacy keeps a trace (audit) | Same flow plus an audit line on the forwarding peer |
| 7 | Flood and abuse of the enrollment window | A hostile LAN neighbour can queue candidacies | Cap pending candidacies (relay: unknown, to read), expire in minutes, one at a time | Cap of 1 to 3, minutes |
| 8 | Is it worth it? | The relay is the one always-on component and enrollment is rare | A: keep enrollment on the relay forever (zero new surface). B: build Part 2 | Owner's call: A costs nothing and Part 1 already removes the relay from daily work |

Order: Part 1 does not depend on Part 2. Part 2 starts with a threat model (rows for the new entry point, the window, the introduction secret) and the owner's answer to questions 1 and 8.
