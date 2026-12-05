# Relay-free operation: enrollment, addresses and documents without the relay

**Status:** SPEC ONLY, nothing built. Requirement (user, 2026-12-05, reverses the "NOT DECIDED" of peer-fallback.md Part 2): "the goal is precisely to avoid the relay for EVERYTHING". The relay stays as an OPTIONAL introducer of last resort; no step may REQUIRE it once one machine of the network is reachable.
Decisions 144 to 152 (index), threat rows T-85 to T-92, open questions OQ-1 to OQ-6 (section 8). Builds on: peer-fallback.md (Part 1 carriers, todo #199; Part 2 questions answered here), replication-algorithm.md, distribution.md, relay-api.md, connectivity.md. Hard rules 1, 4, 5, 6, 8, 11 and T-05, T-25, T-33, T-34, T-39 of threat-model.md.

## 1. Facts (code, read 2026-12-05)

| Topic | Fact |
|---|---|
| TLS layer of the listener | Accepts ANY client key at the TLS level (`requestCert: true`, `rejectUnauthorized: false`, `channel.ts:276-280`); the key is looked up AFTER the handshake and an unknown one is destroyed with a logged reason (`channel.ts:339-340`). The server writes its 33-byte pair proof only after the lookup succeeded (`channel.ts:343`). Pre-auth buffer 1024 bytes (`channel.ts:22`), 16 pending (`channel.ts:12`), 10 s handshake timeout (`channel.ts:13`) |
| Pair proof | HMAC-SHA256 keyed by the pair secret over the TLS exporter of the session (`proofFor`, `channel.ts:67-70`, `exchangeProofs`, `channel.ts:241-247`): the construction reused below |
| Who listens | The daemon: loopback API plus ONE peer listener (hard rule 1; `startPeerListener`, `peerService.ts:1102-1119`). The only other socket code is a UDP SEND for Wake-on-LAN (`wakeSender.ts:37`): no receive socket, no mDNS, no multicast exists |
| Frames after auth | Anything but `run`, `hello`, `revocations`, `requests-list`, `deliver-document` and the notice frames is `unknown-message` with a fixed text (`peerService.ts:886`); an older build therefore refuses a new frame loudly per session |
| Address resolution for `run` | `--address` wins (`peerConnect.ts:52-56`), then pinned addresses of `connections.json` (`:57-59`), then the relay record (`:62-68`): without `relay.json` and without the first two it is an error. `resolvePeerAddresses` asks the relay FIRST and a relay failure throws (`peerAddresses.ts:160-168`). The remembered addresses (`peer-records.json`, `RememberedRecord`: seq, signature, addresses, issuedAt, seenAt, `peerAddresses.ts:21-29`) are used only for display (`listPresence.ts:62-70`) and Wake-on-LAN (`cliWake.ts:407`). T-20 (a) says "last known addresses are used": the code does not do that for `run` |
| Address record | Signed body `{v:1, uuid, addresses (<=8), seq, issuedAt}` (`addressRecord.ts:28-36`), at most 2 KiB; reader checks signature, seq (rollback and same-seq, `:221-228`), 30 days (`:232`); a DNS name is a valid host, `.local` included (`hostProblem`, `:46-58`); only loopback, unspecified and link-local are refused (`destinationProblem`, `:109-112`) |
| Daemon without relay | Works: with no `relay.json` the daemon never calls a relay and publishes nothing (`daemonEntry.ts:257-263`); `--advertise` then says it has no effect |
| Enrollment needs the relay | `join` and `setup` refuse to run without a relay (`cliJoin.ts:99-106`); the candidacy, the approval and the polling are relay calls (relay-api.md "Candidacy", "Approval") |
| Reusable enrollment code | Candidacy validation `reviewCandidacy` (`candidacyReview.ts:68`), sealed approval `sealApproval` / `checkApproval` / `applyApproval` (`approval.ts:57,99,186`), security code `finalCode` (`sas.ts:59`), `importCandidate` for the admin side (`candidateImport.ts:101`). The approval carries ONLY the pair secret with the admin machine (relay-api.md:85); the pair secrets with the others arrive as `peer` documents (distribution.md) |
| Distribution without relay | Direct delivery first (decision 86); with no relay token the admin commands do their local work and say which machines were not told (distribution.md:96-98). Nothing stores a document for a sleeping machine without the relay: that is Part 1 (#199) |
| Admin key placement (CONFLICT) | Decision 23 says one encrypted copy on EVERY machine. README.md:419 lists `admin.key.json` as "(admin machine)" and `importCandidate` refuses on a machine without it (`candidateImport.ts:22-23,64`). I found no code that copies `admin.key.json` to a joined machine (only `admin init` creates it). Treated as UNVERIFIED: the design below must work when the introducer holds no admin key |
| Session remote address | `PeerSession` exposes no remote address (`channel.ts:139-148`); needed only for the "observed" hints of 4.2 |

## 2. Principle and scope

- Relay-free means: a machine that knows ONE reachable machine of the network can enroll, learn addresses, receive documents and revocations through peers only. The relay is tried in addition, never instead of a direct path, and its absence is a state, not an error (P-2: said once with the degraded behaviour).
- Trust never changes: admin signature on registrations, policies, revocations (hard rule 4); pinned keys and pair secret on the channel (hard rule 6); nothing a peer, a carrier or the relay sends is acted on unless authenticated end to end (hard rule 5); documents stay sealed to the addressee (hard rule 11).
- The relay does NOT disappear from the product: it stays the only rendezvous across NAT (section 6).

## 3. Enrollment entry: the 8 questions of peer-fallback.md Part 2

| # | Question | Decision |
|---|---|---|
| 1 | Where does a candidacy enter a peer? | A separate introduction protocol, authenticated by a single-use introduction key typed by the human, in two dial directions (decisions 145, 146). Direction R (the introducer dials the candidate) adds NO inbound surface to any trusted machine and ships first; direction W (the candidate dials the introducer, a time-boxed mode of the existing listener) needs the amendment of hard rule 1 (OQ-1) |
| 2 | What replaces token and rate limit? | The human-opened window (W) or the human-started offer (R), minutes, ONE candidate key, the introduction key, failure caps (3.3) |
| 3 | Security code without the relay | Unchanged: `finalCode(candidate key, admin key, random)` compared by the human on the joining machine (decision 148). The key adds channel authentication the relay path never had |
| 4 | Who may approve | Only a human who unlocks the admin key. The introducer is a courier when it cannot or may not sign (decision 148) |
| 5 | Candidacy confidentiality | Not sealed (name, hostname, address: same disclosure as T-25, now to the user's own machine); the approval stays sealed to the candidate |
| 6 | Revocation of a bad enrollment | Same `machine admin revoke`; the introducer and the courier audit the introduction (3.3, "Audit") |
| 7 | Flood and abuse of the window | One candidate key per window, 5 minutes (max 15), 3 failures per source address, 20 in total close the window (3.3) |
| 8 | Is it worth it? | Yes, ordered by the user (decision 144) |

### 3.1 The introduction protocol (decisions 139, 140)

Roles by socket: the OFFERER listens and shows the key, the DIALER types the key. Direction R: offerer = candidate (`machine join --offer`), dialer = introducer (`machine admin introduce <host:port>`). Direction W: offerer = introducer (`machine admin window open`), dialer = candidate (`machine join --introducer <host:port>`).

| Step | What happens |
|---|---|
| 0 | The offerer draws an introduction key: 80 bits from the CSPRNG, shown as 4 groups of 4 Crockford base32 characters under the label "introduction key" (the candidacy code stays internal, so no two codes meet on a screen, decision 55). The dialer reads it from an interactive hidden prompt: never a flag, never an environment variable (project rule); a typo fails the proof (no checksum) and is retried within the failure caps of 3.3 |
| 1 | TLS 1.3 mutual with self-signed Ed25519 certificates (`mintCertificate`, same as `channel.ts`). Neither side is pinned to anything yet |
| 2 | Frame F1, dialer to offerer, BINARY, exactly 49 bytes: `0x01` + nonce (16) + `HMAC-SHA256(K, "dialer" + E + pkDialer + pkOfferer + nonce)`. `K = HKDF-SHA256(introduction key, info "machine/introduction/v1")`, `E = exportKeyingMaterial(32, "EXPORTER-machine-introduction")`. Same primitives as `proofFor` and `seal.ts`: no new crypto |
| 3 | Frame F2, offerer to dialer, 33 bytes, sent only after F1 verified: `0x01` + `HMAC(K, "offerer" + E + pkDialer + pkOfferer + nonce)`. A caller without the key gets a closed connection and nothing else (no oracle) |
| 4 | Authenticated channel. The normal length-prefixed JSON frames of `Session` follow, with small caps: `intro-candidacy` (candidate to introducer, at most 4 KiB: `reviewCandidacy` fields, `identityPublicKey` must equal the TLS key, optional self-signed address record of the candidate), `intro-pending`, `intro-approval` (the sealed approval, at most 16 KiB), `intro-rejected`, `intro-closed` (fixed reasons) |
| 5 | The human approves with the admin passphrase (section 3.2); the approval is sealed to the candidate key exactly as today (decision 78) and `checkApproval` stays the one verifier; the security code is compared by the human; the candidate pins the admin key only then (`applyApproval`) |

Why a MAC and not a PAKE: a MITM that terminates TLS gets a MAC computed with the real key over ITS OWN session and can guess the key offline against it. 80 random bits make that 2^80 work (same margin as decision 45). A short PIN (6 to 8 digits) would need a PAKE (SPAKE2+, OPAQUE, SRP): none is in `node:crypto` or WebCrypto, a library is a new dependency (ask first) and hand-built PAKE is refused (decision 47). OQ-2.

What F1 and F2 give: the dialer knows the offerer holds the key (so it is the machine the human meant, not a LAN neighbour or an evil twin); the offerer knows the dialer holds it; both bound to this TLS session and both public keys (no relaying to another session). The pre-authentication parser is a length check and a constant-time compare of 49 bytes: no JSON, no allocation proportional to input (hard rule 1 spirit).

### 3.2 Who signs (decision 148)

- The signature is a human act with the admin passphrase (P-5, hard rule 4). A peer is a courier, never a signer.
- Release R-B: the introducer approves ON ITSELF (`machine admin approve` lists "introduction from <address>" next to relay candidacies). If this machine holds no admin key the command stops before any question and says: run the window or the introduction on a machine that holds `admin.key.json`, or wait for forwarding (R-D). This is the safe reading of the CONFLICT above.
- Release R-D (courier): the introducer forwards the candidacy to an admin machine A over its normal authenticated channel (new frames `candidacy-forward` and `approval-forward`, parsed after the full handshake, fixed fields, 4 KiB and 16.5 KiB caps, audited on both machines). A lists it, the human approves, the sealed approval travels back through the introducer to the candidate. The courier reads and alters nothing it can use: the approval is sealed to the candidate key, the registration is signed, and a swapped admin key shows in the security code. It can drop or delay (the candidacy expires, the human retries).
- Security code (T-05) without the relay: the courier or the LAN plays the relay's role. A courier that substitutes its own admin key produces a registration chain that verifies on the candidate (`checkApproval` verifies against the key found IN the approval), so the code comparison on the joining machine stays the control, exactly as in getting-started.md "Why the security code is compared on the joining machine". The introduction key authenticates the CHANNEL; it does not replace the comparison (OQ-3).

### 3.3 Direction W: pre-handshake rules (needs OQ-1)

A mode of the existing listener, off unless a window is open. In `listenForPeers` the unknown-key branch (`channel.ts:339-340`) gets an optional `onUnknownPeer` callback; absent or returning "closed", the behaviour and the log text stay byte-identical to today (test).

| Rule | Value |
|---|---|
| Opening | `machine admin window open [--minutes n]` on the introducer, over the local API token (hard rule 2 intact: the window is local state, never a peer frame). Memory only: a daemon restart closes it. Default 5 minutes, maximum 15 |
| Surface | While open: an unknown client key is routed to ONE introduction slot instead of being destroyed. Known keys: unchanged path, unchanged limits. Closed: unchanged |
| Pre-auth read | At most 49 bytes, within 3 s, then F1 is verified; one byte more or a late frame destroys the connection |
| Slot | One authenticated candidate key per window. Another key after the first success is refused (reason logged). The same key may reconnect (new F1) until the window closes, so a dropped link does not burn the enrollment |
| Failures | 3 per source address block that address for the window; 20 in total close the window and audit it (the human sees "someone on your network tried 20 times") |
| Close | First decision (approved or rejected), timeout, `window close`, failure cap, daemon stop |
| Effect | Pending candidacy only (T-21 class): no right, no policy, no registration without the admin signature |
| Audit | One line each: `introduction-opened` (minutes), `introduction-failed` (source address, reason code, never bytes), `introduction-accepted` (candidate key id, name, hostname, source address), `introduction-closed` (reason); the courier writes `candidacy-forwarded`. No key, no MAC, no passphrase (hard rule 8) |

An agent of the same OS user can open a window (it reads the daemon token, A-2). It then learns the key, which is useless without a LAN position, and the candidacy still needs the passphrase. Accepted (T-84 residual).

### 3.4 Direction R: the candidate offers

`machine join --offer [--port n]` starts a short-lived CLI listener on the candidate (NOT the daemon: hard rule 1 untouched in letter), prints its addresses (reusing `discoverAddresses`, `addressDiscovery.ts:65`), the introduction key and the expiry (15 minutes, the relay candidacy lifetime, relay-api.md:44). It accepts one connection at a time under the rules of 3.3 (same code). The candidate has no rights to lose: a LAN flood costs only the enrollment attempt. Cost: the candidate needs a reachable inbound port (an OS firewall prompt on a fresh machine), which direction W avoids because the introducer's port is already open. Both directions share every byte of the protocol.

### 3.5 What stays after enrollment (relay-free)

- The candidate and the approver can talk at once (the approval holds their pair secret). Every OTHER machine learns about the candidate through `peer` documents: direct delivery when reachable, else Part 1 carriers (#199), else the relay inbox if one is configured. Until a machine installs its `peer` document it cannot connect to the candidate (peer-fallback.md S-1, hard rule 1 untouched).
- `machine admin distribute` reports each machine not told and exits 1 (distribution.md:96-98); the retry command is unchanged.

## 4. Addresses without the relay

### 4.1 Sources and order

| # | Source | Trust | New code |
|---|---|---|---|
| 1 | `--address` | the human | none (`peerConnect.ts:52`) |
| 2 | Pinned addresses of `connections.json` | the human | none (`:57`) |
| 3 | The relay record, when `relay.json` exists and answers | signed by the subject (T-33) | none |
| 4 | REMEMBERED records (`peer-records.json`): relay or carried, highest valid seq | signed by the subject | `peerConnect` falls back here when there is no relay or it fails; source tag `remembered` printed |
| 5 | CARRIED records: `address-have` / `address-put` between peers | signed by the subject | two frames, section 4.2 |
| 6 | Observed hints: the IP a peer last connected from plus its last signed port | none (pinned TLS makes a wrong one harmless) | `PeerSession.remoteAddress` (not exposed today) |

Sources 3 to 6 feed the same store; the connect order is `--address`, pinned, the signed record with the highest seq (relay asked first when configured, 2 s), then observed hints tried last (7 days, at most 2 per attempt, never replacing a signed record, destination rules of T-33; peer-fallback.md "Address hints" applies unchanged).

### 4.2 Carried records (decision 149)

- After `hello`, each side sends `address-put { records }` with its OWN current record first, then at most 7 records it remembers for other machines (frame at most 17 KiB, records at most 2 KiB each). `address-have { <uuid>: <seq> }` (at most 16 entries, P-4) lets a side ask only for newer ones.
- The receiver verifies each record with `verifyAddressRecord` against ITS OWN registration of the subject (`addressRecord.ts:190`): a subject it does not know is ignored (a peer cannot introduce a machine), a lower seq is a rollback and ignored, a higher valid seq replaces. Same checks as a relay record, so a carrier can withhold or replay an old record but never forge or aim a machine at an address its subject did not sign (strictly stronger than the unsigned hints of Part 1).
- The store keeps the VERBATIM signed record (new field `record`), not a rebuilt body: rebuilding from `RememberedRecord` would drop any future body field such as `policyMode` (decisions 131-132). 30 per minute per peer, parsed only after the authenticated handshake, audited once a minute when hit.
- Own announcements: on daemon start, address change and every 7 days (the cadence of `addressPublisher.ts`), the daemon dials each peer at its best known address and sends `address-put`; per peer backoff 60 s doubling to 10 min until the seq is delivered; state `announced-seq` per peer. Home scale: at most a handful of connections (P-4).
- Old builds answer `unknown-message`: the sender notes it once per peer and moves on.

### 4.3 LAN discovery (decision 150)

- Built: nothing new on the LAN. A machine MAY publish its OS name (`--advertise <hostname>.local`, valid today per `hostProblem`): the OS resolver (mDNS/Bonjour) follows DHCP changes, our code adds no socket. UNVERIFIED per OS (Windows 10, Linux without avahi/nss-mdns). Residual: a LAN neighbour can answer the name query, i.e. T-33 limit 2 (it learns the caller's ClientHello) without any relay compromise; the pinned TLS still refuses it.
- Not built: our own multicast or broadcast announcements. They need a UDP RECEIVE socket (a third listener, hard rule 1) whose parser works on unauthenticated bytes (a signed record needs a registry lookup by the uuid inside it). OQ-5.

### 4.4 All machines changed address at once (decision 151)

What exists afterwards: every machine knows only dead addresses and no machine can reach another. Precisely what is needed, in order of preference:

1. A stable name (`.local`, dyndns, reserved DHCP): nothing to do.
2. The relay, if it is configured and reachable: it still serves the new records (optional introducer).
3. Otherwise ONE typed address per machine that is not yet connected: the graph of n isolated machines needs n-1 edges. Type `machine peer connect <m> --address <ip:port>` once on any already-connected machine; the first session exchanges `address-put` both ways, and the connected component then carries the records of its members to each other. Worst case n-1 typed addresses, best case 0. Said by `machine status` ("no known address of <m> answers: ...").

## 5. The relay as optional: code paths, docs, degraded modes (decision 144)

| Area | Change |
|---|---|
| `join` / `setup` | `<relay>` stops being mandatory (`cliJoin.ts:99-106`): `join --offer`, `join --introducer <host:port>` need none. `setup` without a relay creates identity and admin key and registers the first machine locally. UNVERIFIED: whether the self-registration of the first machine can be done locally with the code of `admin register` (`cliNetwork.ts:419`); first task of R-B |
| `run`, `ping`, `list` | Fall back to remembered records (4.1); a relay failure is one `[warn]`, not an error, when an address exists |
| Daemon | No change needed to run without relay (`daemonEntry.ts:257`); adds the announcer, the carried-address frames and the window |
| Documents | Direct delivery (decision 86), then carriers (Part 1), then the relay inbox if configured. `admin allow` to an offline machine says which of the three holds the document |
| Docs | README, getting-started.md (a "Without a relay" case), relay-api.md (relay optional), T-20 (a) wording corrected to what the code does, connectivity.md pointer |

Degraded without any relay: no presence (`online`), no inbox for a machine no carrier meets within 30 days, no rendezvous. HONEST LIMIT: two machines on different networks, each behind NAT with no inbound port and no shared overlay (VPN, WireGuard, Tailscale: connectivity.md S2b), cannot connect, enroll or exchange addresses without a rendezvous. Options remain: port forward, an overlay the user runs, or keep the relay as rendezvous (S5 hole punching is not built, S6 byte relay is refused). Wake-on-LAN across subnets stays impossible (connectivity.md 4.5).

## 6. Threat deltas (T-85 to T-92, summarised in threat-model.md)

| ID | Threat | Mitigation | Residual |
|---|---|---|---|
| T-85 | Introduction listener or window (W) and offer listener (R): an unauthenticated caller reaches a parser; a local agent opens a window | Binary 49-byte pre-auth frame, no JSON before the MAC; one slot; 3 s; failure caps; memory-only window; R keeps trusted machines closed | W amends hard rule 1 (OQ-1); an agent can open a window and read the key (no LAN position, no passphrase: no right) |
| T-86 | Guessing the introduction key: online, or offline from a MITM transcript | 80 random bits; MAC bound to exporter, both keys, nonce; no oracle before F1; failure caps | 2^80 offline work accepted; a SHORT key is NOT acceptable without a PAKE (OQ-2) |
| T-87 | LAN flood or occupation of the window or offer | Slot, per-address block, total cap closes and alerts, minutes; trusted machines unaffected in R | A neighbour can deny the enrollment (retry) |
| T-88 | Malicious courier (R-D): drops, delays, swaps the admin key, reads the candidacy | Approval sealed to the candidate; registrations signed; security code compared on the joining machine; candidacy not secret (T-25 class); audit on both ends | Drop and delay; the courier learns name, hostname, address of the candidate |
| T-89 | Address poisoning through carried records | Only records signed by the subject, verified against the receiver's own registration; seq rollback refused; unknown subjects ignored; store keeps verbatim records | Replay of an old record and withholding (T-33 limit 1 unchanged); first contact accepts any record under 30 days |
| T-90 | Observed and `.local` hints steer a caller to an attacker | Pinned TLS refuses any wrong machine; hints last, capped, 7 days, never over a signed record, destination rules | The attacker learns the caller's ClientHello (T-33 limit 2), now reachable from the LAN without a relay compromise |
| T-91 | Address announcements and `address-put` flood or amplification | Authenticated frames only; 30 per minute per peer; per-peer backoff; at most 8 records, 2 KiB each | None beyond a trusted peer's noise |
| T-92 | Revocation reach without the relay (delta of T-06, T-82) | Unchanged mechanisms (catch-up `hello`, carriers of Part 1); `machine status` lists peers behind | A machine that never meets a peer holding the list stays unaware: with no relay the 30-day inbox safety net does not exist |

Hard rules: 1 amended only by W (OQ-1); 4, 5, 6, 8, 11 unchanged; 8 observed (the introduction key and the passphrase never reach a log, an error or the audit line).

## 7. Phasing, TDD, parity

| Release | Content | Depends on |
|---|---|---|
| R-A | Remembered-address fallback in `peerConnect`, relay optional for `run`/`ping`/`list`, `.local` documented, `status` wording, T-20 corrected | nothing |
| R-B | Introduction protocol in `machine-core` (key, MAC, frames, caps: pure) and `machine-transport` (offerer, dialer); direction R; approval on the introducer; audit; first machine without relay; `join` / `setup` without relay | nothing |
| R-C | Direction W: window, `onUnknownPeer`, caps | OQ-1 answered by the owner (amendment of hard rule 1) |
| R-D | Courier: `candidacy-forward` / `approval-forward` | R-B |
| R-E | `address-have` / `address-put`, announcer, verbatim record store, observed hints | `PeerSession.remoteAddress` for hints only |
| Part 1 (#199) | Carriers for documents | completes S-1: documents for machines that sleep or enrolled while a peer slept; revocation reach (T-92). Enrollment and addresses (R-A to R-E) do NOT wait for it; without it `distribute` reports who was not told |

Old builds need no reader-first release: every new frame is `unknown-message` there (`peerService.ts:886`) and every new path is opt-in.

TDD (P-7; core tests have no I/O, front-ends thin):

1. core: MAC vectors (fixed key, exporter, keys, nonce) and cross-check between the dialer and offerer functions; roles swapped, wrong key, wrong exporter, wrong public key, replayed F1 in another session: all refused.
2. core: F1 of 48 or 50 bytes, wrong version byte, trailing bytes: refused without allocation proportional to input.
3. core: key encoding (Crockford, case, `O`/`0`, `I`/`L`/`1`), length, entropy source; the key never appears in an error, a log or an audit line (grep tests).
4. transport: with no window the unknown-key path is byte-identical to today (message, timing, no write); with a window, slot, 3 s timeout, per-address block, total close, reconnect with the same key, refusal of another key.
5. transport: a MITM that terminates TLS and relays F1 fails (different exporter and keys).
6. cli: R end to end between two in-process machines (offer, introduce, approve, security code equal, pin); W end to end; both without any relay object present (a test double that throws on any call).
7. cli: introducer without admin key stops before the question with the fix; courier end to end (R-D) with a hostile courier that swaps the admin key (code differs, nothing pinned).
8. cli: `peerConnect` with no relay and a remembered record connects; with a failing relay warns and connects; with neither says what to do; `--address` and pinned still win.
9. core and cli: carried records (unknown subject, rollback, same-seq other bytes, bad signature, loopback host, expired, over 2 KiB, over 8 records, rate limit); announcer backoff with a fake clock; old peer answers `unknown-message`.
10. scenario: all addresses changed, one typed address, convergence of the component (n-1 rule); relay present and absent.
11. `npm run test:relay` unchanged (the relay path must pass with the new code present).

Parity (app-module-parity.md): P1.12 introduction state (window or offer open, expiry, candidates, failure count) on the Machines page, read only; P2.10 open and close the window from the page (sensitive route, no passphrase, the key shown once behind the PIN); P2.1 gains the source "introduction (via <machine>)" in the Candidacies table and the same approve dialog. The offer and introduce commands, `join` and `setup` stay CLI only (machine not enrolled; interactive key prompt).

## 8. Open questions for the owner (security posture or irreversible)

| # | Question | Options | Recommendation |
|---|---|---|---|
| OQ-1 | Amend hard rule 1 for direction W: during a human-opened window the peer listener also accepts one unauthenticated frame of 49 bytes from an unknown key | A: yes, W ships (candidate dials the already open port, no firewall step). B: no, only R (introducer dials the candidate; zero new inbound surface on trusted machines, a firewall prompt on the new machine). C: both, W later | C: ship R (R-B) first; decide W after you have used R. Reversible by removing the callback; the amendment text is part of R-C |
| OQ-2 | Strength of the introduction key | A: 80 bits typed (16 characters, once). B: a short PIN, which needs a PAKE (new dependency, or none in Node/WebCrypto, refused if hand-built). C: 100 bits (20 characters) | A. Revisit only if typing 16 characters proves a real obstacle; B means a dependency decision with the owner of the supply chain (AR-9) |
| OQ-3 | May the security code comparison be skipped when the approver is the introducer and the key authenticated the channel? | A: never, keep decision 50 (one comparison). B: skip in that case only | A. The key protects the channel, not the case where the human typed it into the wrong machine; one comparison is the accepted cost |
| OQ-4 | The admin key on joined machines (decision 23 versus code) decides who can introduce and approve | A: keep as coded (only machines that ran `init`/`setup` hold it) and use the courier (R-D) for the rest. B: copy the encrypted key at enrollment (sealed in the approval; one more offline-guess target per machine, AR-7) | A, after you confirm the facts: is it intended that a joined machine has no `admin.key.json`? Irreversible in effect: a copied key cannot be un-copied |
| OQ-5 | Our own LAN announcements (multicast/broadcast) to remove the n-1 typed addresses | A: no (OS `.local` names, relay, typed addresses). B: yes, a UDP receive socket: a third listener (hard rule 1), a parser on unauthenticated bytes | A. The case is rare (every machine changes address at once); B is permanent surface for it |
| OQ-6 | Unsigned observed-address hints (4.1 row 6) | A: yes, last, capped (Part 1 question 1). B: no | A: only the IP of an authenticated session, tried last; the residual is T-33 limit 2 already accepted for relay records. B costs nothing if you refuse more reach |

## 9. Not grounded in code (to read before building)

- Whether the first machine can register itself with no relay using the code behind `admin register`.
- Whether any path copies `admin.key.json` to a joined machine (decision 23 versus README.md:419).
- `.local` resolution on the three target systems; Windows firewall behaviour for the transient offer listener.
- Remote address on `PeerSession`; the exact local API command names (`openWindow`, `introductions`).
- The fixed-length binary frame next to the length-prefixed JSON framing of `Session` (`channel.ts:9`): read the `ByteStream` reuse (`channel.ts:79-136`) before choosing the exact buffer API.
- Everything about the relay (poc-node) is untouched: the optional use needs no relay change.
