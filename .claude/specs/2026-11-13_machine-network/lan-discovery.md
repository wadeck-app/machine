# LAN discovery: machines find each other without typing an IP

**Status:** BUILDING (decision 185, threat rows T-147 to T-155, D-lan-discovery-go 2026-12-20). Request: user, 2026-12-20 ("je veux éviter de devoir trouver les ip"); scope: find the `ip:port` of the machines of the machine network, for `join`, `peer connect`, `run` and any other address, and NOTHING else (no state beacon, no other feature). Reopens decision 150 (superseded). Builds on: relay-free.md (4, 10), peer-fallback.md Part 1 (address hints), threat-model.md hard rules 1, 4, 5, 6, 7, 8 and T-33, T-34, T-85, T-86.

Decided by the user's explicit order: NO typed join code (the earlier "ONE join code with a key fingerprint" design is removed); `machine join` lists what it found and the user picks, then the unchanged 4-digit PIN. Section 13.

## 1. Answer

Yes: LAN discovery is a UDP datagram sent to a multicast group or a broadcast address that every machine of the subnet can receive. Nothing in Node does it for us (`node:dgram` only, no mDNS API; no dependency is added). Recommended: a tiny protocol of our own (section 4), not mDNS (section 3). It yields ADDRESS HINTS only: trust stays mutual TLS with pinned keys (decision 47), so a wrong or hostile hint can only fail or slow a connection.

## 2. Goals and non-goals

| Goal | Non-goal |
|---|---|
| (A) Enrolled peers learn each other's CURRENT LAN address with no relay and no typed IP (DHCP change, `peer connect` pinned address gone stale, machine added with `join --via` that knows only the introducer: the OTHER-peers gap of relay-free.md 10) | Trust, enrolment or any right from a datagram (hard rule 4: a hint creates nothing) |
| (B) A NEW machine, not enrolled, finds the machines of the network: `machine join` scans, lists the machines that answered (name, address, short key fingerprint) and the user picks one, then the 4-digit PIN | uuids, window state (open or not), policy; the machine name is announced to a scan (user decision: the leak is nothing) |
| Silent for strangers: an unauthenticated datagram gets no answer, except the fixed scan of (B), which gets port, name and key fingerprint prefix | Crossing routers, NAT, VPN overlays (relay or `--address`, connectivity.md S5, S6) |
| Loud state: on, off, listening, blocked-or-silent, each with the fix | DNS-SD / `.local` publication for other tools; opening or editing the firewall (hard rule 7: never elevated); a Machines page line (not asked) |

## 3. Mechanism comparison

| | mDNS / DNS-SD (UDP 5353, 224.0.0.251, ff02::fb) | Custom UDP announce and query (section 4) |
|---|---|---|
| Node support | None native: DNS wire codec by hand or a new dependency | `node:dgram`: `addMembership`, `setMulticastTTL`, `setMulticastLoopback`, `setMulticastInterface`, `setBroadcast`, `reuseAddr` (Node docs, not run here; the only UDP code today is the Wake-on-LAN sender, `wakeSender.ts`, send-only) |
| Pre-authentication parser | DNS names with compression pointers (a classic source of bugs), variable records | Fixed layout, at most 256 bytes, no allocation proportional to input |
| Privacy | Instance and host names are plain text, readable by every LAN host and every Bonjour browser | Announce and query: an address, a port, a random nonce and per-peer tags; the scan answer adds the name and a key fingerprint prefix (section 4) |
| Coexistence | 5353 is owned by the OS responder (Windows Dnscache, macOS mDNSResponder, avahi): sharing needs `reuseAddr` and on macOS `SO_REUSEPORT`; our records would show in the OS browsers | Own port, no OS component involved |
| Firewall | The built-in rules cover the OS service, not `node.exe`: a prompt (Windows) or a block appears anyway | Same prompt once per program: no worse |
| Interop value | `.local` names resolve for ssh and browsers | None needed |
| Verdict | Rejected | Chosen |

Free baseline, no code: a `.local` name is already a valid host (`hostProblem` accepts `mac-m2.local`, `addressRecord.ts:48`), so `machine join --via mac-m2.local:47921` works wherever the OS resolves it. NOT checked on the user's four OS (Windows 10, macOS, Linux need their mDNS client or avahi/nss-mdns).

Multicast or broadcast:

| | IPv4 subnet broadcast | IPv4 multicast (TTL 1) | IPv6 multicast ff02:: |
|---|---|---|---|
| Needs group membership | No | Yes (IGMP) | Yes (MLD) |
| Known failure | Client isolation | IGMP snooping without a querier, Wi-Fi APs that drop or slow multicast, client isolation | same, plus the listener binds IPv4 by default (`DEFAULT_PEER_HOST = '0.0.0.0'`, `daemonEntry.ts:39`), so IPv6 peers are unreachable until `--peer-host ::` |
| Code already there | Directed broadcast computation for Wake-on-LAN (`wake.ts`, `wakeSender.ts`) | none | none |

Recommended: IPv4, send every datagram on each eligible interface to BOTH the group and the subnet broadcast (receivers deduplicate by nonce); IPv6 in a later phase, when the listener is IPv6-capable. Link-local IPv6 sources are useless anyway: `hostProblem` refuses a zone id (`addressRecord.ts:50`) and `destinationProblem` refuses link-local.

## 4. Protocol v1 (constants fixed at build and recorded here; permanent once released)

Datagram, big-endian, at most 256 bytes, UDP port `DISCOVERY_PORT` (proposed 47921, the default peer port, so one firewall line covers TCP and UDP), group `239.255.47.21` (administratively scoped, proposed, not checked against other software on the user's network):

| Field | Size | Note |
|---|---|---|
| magic `MCHD`, version 1 | 5 | anything else: dropped, no answer |
| type | 1 | 1 announce, 2 query, 3 scan-answer (B), 4 scan (B) |
| window | 4 | `floor(epoch seconds / 60)` (types 1, 2) |
| nonce | 8 | CSPRNG, one per datagram |
| address | 1 + 4 or 16 | types 1, 2: the SENDING interface address only (never the other interfaces, T-155); must equal the datagram source |
| port | 2 | TCP peer port (types 1, 2, 3) |
| tags (types 1, 2) | 8 x 16 | one per trusted peer, filled to 8 with random bytes (the number of peers is not leaked) |

Types 3 and 4 have their own fixed sizes: scan (4) = magic, type, nonce, zero padding, exactly 64 bytes; scan-answer (3) = magic, type, nonce echoed, TCP port (2), key fingerprint prefix (8 bytes: the first 16 hex of `keyId(server key)`, information only, unauthenticated), name length (1), name (1 to 32 ASCII characters, `machineNameProblem`) = 25 + name, at most 57 bytes. The address of an answer is its datagram SOURCE (no payload field, nothing to forge, no other network address can leak). One answer is smaller than the scan (57 < 64), so a UNICAST scan has no amplification. A scan sent to the group or the broadcast address is another matter (security review 2026-12-20, corrects an earlier claim of "no amplification"): a host on the LAN that spoofs the source address of a victim gets one answer from EVERY machine with discovery active, all addressed to the victim: N machines send N answers of at most 57 bytes for one 64-byte datagram (about N times the packets, 0.9 N times the bytes). Bounded by: the source must be on-link (the victim is on the same subnet, never an off-link host), at most one answer per source per 2 s, every answer waits a random 0 to 500 ms (the burst is spread, not stopped), and N is the number of machines of the user's network with discovery active (a handful). Accepted, residual in T-150. The announced name and fingerprint are unauthenticated (any host can forge them): the list shows them as information.

Tag for recipient R from sender S: `HMAC-SHA256(K(S,R), "machine/discovery/v1" | type | S uuid | R uuid | window | nonce | address | port)` cut to 16 bytes, `K = HKDF-SHA256(pair secret of S and R, "machine/discovery-key/v1")`. Same primitives as the pair proof (`proofFor`, `channel.ts:68`), no new crypto (decision 47), key separated from the pair proof. A stolen admin key can recompute every pair secret (T-36), so it can also forge hints: same power as today, bounded to hints.

What is NOT in an announce or query: uuid, name, hostname, key id, key, policy mode, version, window state, any secret or PIN (the scan answer carries the name and a key id prefix, section 6). Per window and nonce the tags are fresh, so a passive observer sees an IP, a port and 128 random-looking bytes, and cannot link a machine across windows except by its IP.

Receiver, in this order, each step silent on failure and counted: size and layout; rate (global 20 per second, 5 per second per source, token buckets); source is on-link (a HOST address inside the subnet of an active interface, never its network, broadcast or own address; `rinfo` carries no interface, so subnet membership is the check, which is why `planInterfaces` refuses an interface whose subnet overlaps a non-active one, N2); the per-source rate bucket is taken before the global one (N4); then by type. Types 1 and 2: address in payload equals source; for each trusted non-revoked peer P compute the tag P to me and compare in constant time; window within +-1 of now (a valid tag outside it is reported as "clock of P differs by about N min", A-5, never silently ignored); nonce not seen (cache 1024 entries); own nonce ignored (multicast loopback off). Type 4: exact size and zero padding, then ONE answer (type 3) to the source, at most one per source per 2 s (the group and broadcast copies of one scan collapse into one answer), no HMAC. Cost per datagram: at most (peers) HMACs.

Announce: at daemon start 3 times (0, 2, 6 s), then every 60 s with up to 10 s jitter, and when the address set changes. Query (type 2): "I look for P": one tag, sent by `discovery scan` and by a failing `run` or `ping`; the peer answers with ONE unicast announce to the source, at most one per source per 10 s, never larger than the query (no amplification; a query that fails verification gets nothing, no oracle).

## 5. Use A: enrolled peers

- The daemon keeps hints in memory and in `<configDir>/discovered.json` (uuid, host, port, `seenAt`, no secret, written atomically, 0600), at most 4 per peer, life 10 minutes, so a `machine run` process without a daemon of its own still benefits.
- Destination rules of T-33 apply (`destinationProblem`: no loopback, unspecified, link-local); a hint never replaces a signed record and is never written to `peer-records.json` (rollback guard of T-33 untouched).
- Order of addresses: `--address`, pinned (`connections.json`), discovered (at most 2 tried, heard in the last 10 minutes), signed relay record, remembered record. Deviation from the unsigned-hint rule of peer-fallback.md (hints after every signed address): a stale record costs `CONNECT_TIMEOUT_MS` = 3 s per dead address (`peerAddresses.ts:244`), and a discovered hint is authenticated by the pair secret and fresh, unlike an unsigned one. Each use is printed once: `[info] mac-m2: 192.168.1.20:47921 found on the LAN 14 s ago`.
- The tag authenticates the SENDER as that peer (pair secret), so a hint is stronger than the "unsigned hint" of peer-fallback.md, and weaker than a signed record only in that it is not replayable proof of a seq.
- Closes the other-peers gap of `join --via` for the LAN: after approval the new machine and each peer hold a pair secret (the `peer` documents), so each can recognise the other's datagrams. Before the `peer` document is installed on a peer, that peer cannot recognise the new machine (peer-fallback.md S-1).
## 6. Use B: `machine join` finds the machines of the network (decision D-lan-discovery-go)

No secret exists on the new machine, so nothing it sends can be authenticated. Scan and answer; the answer carries what the joiner needs to choose.

1. Every daemon with discovery active (section 7) answers a type 4 scan with a type 3 answer: TCP port, machine NAME, key fingerprint prefix (information only). The address is the datagram source. No uuid, PIN, window state or count. A daemon with discovery inactive answers nothing.
2. `machine join` with no `--via` (no relay named or stored): the CLI process itself sends the scan on every eligible interface (group and broadcast, ephemeral source port, no daemon needed) at 0, 0.5 and 1.5 s and listens 3 s. It keeps answers whose nonce matches and whose source is on-link with a usable address (destination rules of T-33), deduplicates by `ip:port`, at most 2 per source IP (one host cannot fill the list with invented machines), 16 shown; the others are counted and the list says `N more answered` instead of cutting silently.
3. It lists the machines found, one per line, NAME, `ip:port`, short key fingerprint (`ABCD-EF01`, announced by the machine itself and NOT verified: it does not prove which machine this is, a rogue host announces its own key), and asks which one. At most 2 answers per source IP and 16 in all are listed (no per-/24 cap: a real LAN holds every machine in one /24; a host spoofing 8 on-link addresses can still fill the list, accepted), the first answer of each source first, and "N more answered" says what was left out (`--via` reaches it); the scan keeps only answers of its own nonce from a usable on-link source, at most 256 (N3, H2). Never auto-picked, even when one answered: the user types the number (or `y` for the only one). Then (decision #396, 2026-12-20, section 6.1) the joiner CONNECTS, reads the key the host really presented, shows its FULL fingerprint and sends nothing; typing the PIN, at the existing hidden prompt (decision 179), is the validation. Then the security code and the admin signature.
4. Nothing answered: the error names the causes (discovery inactive on the introducer, no daemon running, UDP 47921 blocked, client isolation, another subnet) and the fixes (`machine discovery enable` there, or `--via <host:port>`). No TTY: refused with `--via`.
5. `machine admin invite` opens the daemon's introduction window, which turns discovery ON on every eligible interface for its duration (section 7), so no enable step precedes a join. It prints the address(es), the PIN and the FULL fingerprint of the key this daemon presents in TLS (`formatFullKeyFingerprint` in core: the whole 32-hex key id, uppercase, 8 groups of 4; the list keeps the short `ABCD-EF01`, which is the first group pair of the full one). The human compares it with the one the joiner shows before typing the PIN (section 6.1, decision #396). Then the exact `machine join` to run.
6. `machine join --via <host:port>` stays a FULLY SUPPORTED option, never deprecated: no scan, no datagram, straight to the connection, the fingerprint and the PIN prompt (use it when discovery is blocked or the address is known). With a scan pick, the announced short fingerprint of the list is compared with the key really presented: a difference aborts BEFORE the prompt, naming the cause (spoofed announce) and the fix. The scan flow is `machine join` without `--via`; both are documented in the help. Likewise `machine peer connect <machine> --address <host:port>` and `--address` of `run`/`ping` stay as they are and win over any discovered hint (section 5).

### 6.1 The PIN offline test and the scrypt stretch (T-151, T-86; security review 2026-12-20)

**Decision #396 (2026-12-20, owner, supersedes the next paragraph where it says the proof goes first).** The joiner now sends NO proof and NO PIN until a human compared the key:

1. `machine join` (scan or `--via`) connects in TLS and reads the key REALLY PRESENTED in the handshake (not the UDP announce), sends nothing and KEEPS the connection open. It prints: "Connected to <name> <address>. Its key fingerprint: <full>. Compare it with the one shown by `machine admin invite`. Type the PIN only if they are identical (Ctrl-C otherwise)." and reads the PIN at the hidden prompt. No other question sits between the two. Typing the PIN is the validation.
2. The proof is sent on the SAME TLS session after the PIN (it stays bound to the TLS exporter of the session whose key was shown). `openGuestChannel` / `GuestChannel.prove` in `machine-transport`; `connectAsGuest` is the two steps back to back.
3. Fingerprint shown: the FULL key id (SHA-256 of the raw Ed25519 key, first 16 bytes = 32 hex = 128 bits), 8 groups of 4, on both machines with one formatter. Chosen over the 8-hex short form (32 bits: a host can grind a look-alike key) and over 16 hex (64 bits: a long grind against a key that never changes, but nothing is gained by arguing about it): 128 bits needs no argument.
4. Host side: the first-proof limit of a guest connection is `INTRODUCTION_FIRST_PROOF_WAIT_MS` = 5 minutes (was 3 s), and never more than the remaining time of the window (`min`, computed in `introductionService.onUnknownPeer`). The guest path replaces the 10 s handshake timer of the listener. Guests have their OWN pool (L3, `maxGuests` 4 in all, `maxGuestsPerAddress` 2, own reasons in the rejection log): an idle guest never takes a slot of the pool of unauthenticated connections of registered peers. Unchanged: zero decrypted proof bytes count no failure, 3 failed proofs close the window, single use. Joiner side: the PIN prompt waits at most the same 5 minutes (`--prompt-timeout` overrides), then fails loudly: run `machine admin invite` again if the window is gone, then `machine join` again.
5. Result: the offline PIN test by a host that attracted the joiner is CLOSED when the user compares the fingerprint (the human check is typing the PIN: a rogue host presents another key, the fingerprint differs, no PIN is typed, nothing is held). When the user types the PIN without comparing, only the scrypt cost remains (the numbers below). The announce fingerprint of the list stays informational; if it differs from the presented key the join aborts before the prompt. Review L1: scrypt is a speed bump (minutes to an hour for a rogue with 100+ cores), not a barrier; only the human comparison of the fingerprint (before the PIN) and of the security code (before the admin signature) stops a rogue.
6. Residual (accepted by the owner): a host can hold the guest pool (4 idle connections in all, 2 per address) for up to 5 minutes each (or the end of the window): a denial of the join, no right gained. L3: `machine admin invite` prints the count of idle guest connections when it changes (`status.idleGuests`). L2: when the window ends (decision, time, 3 failures, close, daemon stop) every connection that still waits for a PIN is destroyed, and a proof that arrives after the end is never answered (`GuestAdmission.stillOpen` is checked right before the server proof is written, `onWaiting` hands the host a `drop`).
7. Review M1, both directions of the comparison: `machine join` prints the FULL fingerprint of ITS OWN key at connect; the candidate view of `admin approve` / `admin invite` carries the full fingerprint computed from the key received (for the introduction window that key is the TLS-proven one: `parseCandidacyFrame` refuses any other), and the y/N question repeats it and asks to compare before y. NOT done: the app-module approval page shows no fingerprint (the page still approves without it).


The joiner sends its 33-byte proof FIRST, before any check of the server key (`exchangeProofs`, `channel.ts`; `connectAsGuest` pins no server key). The proof is an HMAC over a TLS exporter of that session keyed by the PIN-derived secret. A host that is not the real introducer and attracts the joiner (a forged scan answer, a MITM, a typed wrong address) therefore holds one proof and can test PINs offline with no cap, whereas the real introducer caps guesses at 3 per window. Discovery makes the attraction cheap (any LAN host can answer a scan). The fingerprint in the list is information only and is NOT checked before the proof: it protects nothing here (an earlier draft of this spec said otherwise; that was false and is removed). A typed fingerprint code that would have checked it was rejected by the user.

Decision (user challenge "how can you accept offline validations"): the offline test is NOT accepted as free. The PIN is stretched with scrypt so that each guess costs a measured second:

- Secret = `HKDF-SHA256(scrypt(PIN, salt = "machine/introduction/v3", N = 2^18, r = 8, p = 3), info = "machine/introduction/v3")`. One constant in core (`INTRODUCTION_KDF`, `introduction.ts`). One derivation per window on the host, one per join on the guest. The guest proof carries version 2; a joiner or host of the older introduction (v2, PIN not stretched) is refused loudly with "update both machines" (the host log and audit line, and the joiner's error list it among the causes).
- Measured ONCE (Node 24, Windows 10, this development machine, 2026-12-20): one derivation 1016 ms and 256 MiB. A test asserts one derivation takes between 100 ms and 5 s; no loop of derivations is run anywhere.

Worst case for an attacker holding one proof (10,000 PINs, 1.016 s each, computed from the measurement, not measured):

| Attacker | Time to test all 10,000 PINs | Against the joiner handshake (10 s) | Against the 15-minute window (900 s) |
|---|---|---|---|
| 1 core | 10,160 s (2.8 h) | 1,016 times | 11 times |
| 16 cores (memory 4 GiB) | 635 s (10.6 min) | 63 times | 0.7 times (inside the window) |

Reading, stated plainly: the margin against the handshake is above 100 (single core, 1,016 times; 63 times with 16 cores, below 100 for a strong attacker), so a rogue host cannot recover the PIN in time to answer the joiner as a convincing introducer (it must send a valid server proof within the 10 s handshake or the joiner gives up). The margin against the 15-minute window is 11 (1 core) and below 1 (16 cores): an attacker who attracted ONE joiner can still recover the PIN within the window and knock at the REAL introducer as a guest. Reaching 100 times on 900 s would need about 90 s per derivation on every join (rejected: unusable). So scrypt narrows the first attack and does NOT close the second. What stands in the way of the second: the candidacy needs the admin signature after `machine admin approve`, which shows name, hostname and ADDRESS of the candidate (an address that is not the joiner's is the cue), the slot is single and the window closes at the first decision; the attacker gets no right without that signature (hard rule 4). Open for the owner: whether that is enough or a human-checked binding to the introducer is wanted (the typed code was refused).

| Attacker | Gets | What stands |
|---|---|---|
| Fake introducer F toward the joiner N | One proof, then the stretch cost per guess (above); with the PIN F could send an approval signed by its own admin key | The security code is compared against the REAL admin machine, which shows one only after approving a candidate; a user who answers `y` to an unmatched code pins F's admin key (worst case) |
| Whoever recovered the PIN, toward the real introducer | A candidacy with a name of its choice, and the slot | The admin signature after `machine admin approve` (name, hostname, ADDRESS shown) |
| Either | No right: no admin signature is forged, pinned admin keys and TLS pins are untouched | Hard rule 4 |

Server changes KEPT: (1) a connection that sends no proof counts as a failed proof today (`authenticateGuest` catch), so a probe or a wrong address that reaches a machine with an open window would burn one of its 3 tries; the server counts a failure only when at least one decrypted proof byte arrived (zero bytes, closed or late, count nothing; tested on the decrypted stream: junk that is not TLS reaches no callback, a finished handshake with no application byte counts nothing). (2) Because of (1), one remote address may hold at most 4 unauthenticated connections at once (`DEFAULT_MAX_PENDING_PER_ADDRESS`), so a host cannot keep all 16 pending slots busy for 3 s each. Hard rule 1 text ("reads exactly one 33-byte proof frame") is unchanged.

The joiner's `[ok] connected` line no longer claims identity: the PIN proves only that the other end knows it; the security code decides (`joinVia.ts`).

## 7. Activation, CLI, status line

States of the service, from `<configDir>/discovery.json` `{ v: 1, mode: 'auto' | 'on' | 'off' }` (local, unsigned like `hold-limits.json`: never read from a peer, a request or a policy, T-64 pattern; absent file = `auto`; damaged = loud error, never "off"; a same-user process can flip it, A-3):

| Condition | Active interfaces |
|---|---|
| mode `off` | none (even during an invite window) |
| mode `auto`, Windows | interfaces whose category is Private or DomainAuthenticated (7.1) |
| mode `auto`, macOS | none, until an introduction window opens: no Private/Public category exists there (verified on mac-m2, macOS 26.5.2: `networksetup -listallhardwareports` and `ifconfig -l` expose adapters only; application firewall `socketfilterfw --getglobalstate` = disabled) |
| mode `auto`, Linux | none, until an introduction window opens; candidate signal (firewalld zone, NetworkManager) pending the outputs of thinkcentre set c63f20a1 (task #372) |
| mode `on` | every eligible interface (list below), the category is reported but not applied |
| any mode but `off`, an introduction window open (use A and the socket) | every eligible interface, whatever its category, until the window closes |
| the join scan answered (use B, #399, D-discovery-join-invite-only) | ONLY while an invite window is open, never on a Public interface, in any mode (`mode on` does not widen it): Windows needs a readable Private or Domain category (unreadable = no answer, cause named); macOS and Linux have no category, so RFC 1918 addresses only (Linux classification still unknown). The check is live (a closed window answers at once) and by source subnet (`planScanInterfaces`, `scanSubnets` of the receiver); a scan interface that overlaps a skipped subnet is refused. `machine admin invite` prints `public network: ... use machine join --via <address>` for each real network not scanned |

- Eligible interface: non-internal, IPv4, not link-local, name not matching the virtual heuristic (`VIRTUAL_NAME`, `addressDiscovery.ts:24`: docker, vEthernet, tailscale, wg, tun...).
- `machine discovery` (bare group: read-only view, decision 66): mode, active interfaces, skipped ones with the reason, peers heard (name, address, age). `enable` (mode `on`), `disable` (mode `off`, sockets closed at once), `scan [--json]` (one-shot scan: lists the machines that answer, by name and address, and says which enrolled peers did not), `view`. Help in the four forms of decision 66. NO interface confirmation prompt (user order): `enable` prints the interface list and the per-OS firewall note, information only.
- Status, one line in `machine status` (and `--json`), daemon log at start, same words:
  - `discovery: auto, nothing active (Windows: no Private interface; elsewhere: until an introduction window opens; machine discovery enable to force it)`
  - `discovery: on, UDP 47921 on 192.168.1.20 (Ethernet); heard 2 of 3 peers in the last 10 min`
  - `discovery: off (machine discovery enable)`
  - `discovery: ACTIVE BUT NOT LISTENING: <bind error>` with the fix
  - `discovery: on, nobody heard in 10 min`: cannot tell "nobody announces" from a firewall dropping inbound UDP 47921 or client isolation, so it names all three; when the peer answers on TCP (T-49) yet is never heard: "reachable by TCP but silent on discovery: inactive on that machine, or UDP 47921 blocked on one side".
  - Clock: `peer mac-m2 clock differs by 7 min: its announces are ignored (T-26 class)`.
  - Each skipped interface is named with why.
- Firewall: no rule is ever created (hard rule 7). `enable` prints the per-OS note (Windows: allow `node.exe` on the network profile in use, inbound UDP 47921; macOS: allow incoming connections for `node`; Linux: `ufw allow 47921/udp` or the firewalld equivalent). UNVERIFIED: whether the Windows prompt created by the TCP listener also covers UDP.
- Parity (app-module-parity.md): enable, disable and scan stay CLI; no page line.

Residual accepted: `mode on` persists, so a laptop enabled at home still answers on a cafe network until `disable`; on Windows `auto` never does (Public category stops it), except during an invite window, which is the user's explicit act.

### 7.1 Network category (Windows)

Verified on THIS machine (Windows 10 Pro 10.0.19045, 2026-12-20, read-only `Get-NetConnectionProfile`): Ethernet Private (192.168.1.220), Tailscale Private (100.100.213.82), the virtual vEthernet adapters have NO profile (Up, yet absent), disconnected adapters no profile. Consequences: (1) the category is per connection, readable without elevation, 0.34 s per call; (2) it does not exclude VPNs (Tailscale is Private), so `VIRTUAL_NAME` stays; (3) "no profile" must be handled, not assumed Public; (4) the profile `Name` is localized (French here): match on `InterfaceAlias` and the numeric category only.

Reading: a child process `powershell -NoProfile -Command "Get-NetConnectionProfile | Select InterfaceAlias,NetworkCategory | ConvertTo-Json -Compress"` (`windowsHide`, no visible window), JSON parsed by the pure core, spawned only when the address set or an invite window changes. Enum 0 Public, 1 Private, 2 DomainAuthenticated: only 1 observed, 0 and 2 from the PowerShell documentation, UNVERIFIED. Native `INetworkListManager` is not considered (no native module).

Rules: Private or Domain: active. Public: skipped and named (`Wi-Fi "Cafe" is Public: set it to Private in Windows settings, or run machine discovery enable`). UNKNOWN (no profile, powershell missing or blocked, unparsable output): skipped AND `category unknown: <cause>` in status and log, never treated as private, never silent. macOS and Linux: nothing verified (the repo only uses `nmcli device status` for Wake-on-LAN advice, `wakeInfo.ts:53`); the list says `category: not detectable on this OS`. Not a trust proof: a mislabeled home network is still eligible.

## 8. Daemon design: one place

- Pure, `packages/machine-core/src/discovery.ts` (no I/O): codec, tag, window and nonce rules, rate buckets, hint table, interface eligibility from an injected `networkInterfaces` shape and category map, activation rule (7), scan answer, status derivation, candidate list. P-7.
- I/O, `packages/machine-cli/src/discoveryService.ts` next to `wakeSender.ts`: one `DiscoverySocket` interface (bind, join, send, close, on-message; same injected-socket pattern as `WakeSocket`), real `dgram` behind it. Created by the daemon after the peer listener, closed with it; exposes `hints(uuid)`, `status()`, `scan()`, `setWindowOpen(bool)`. `machine-transport` is untouched except the server change of 6.1.
- Nothing active: no socket exists, behaviour byte-identical to today (tested).
- The one-shot CLI scan (`discovery scan`, `join`) uses the same codec with an ephemeral source port and no group membership.

Cost of listening, measured ONCE (2026-12-20, Node v24.22.1, Windows 10, loopback only): idle UDP socket +0.4 MB RSS, no measurable CPU; 1000 datagrams of 256 bytes received with 0 lost; handler with 7 HMAC-SHA256 tags of 40 bytes, mean 18.2 us per datagram (about 0.04 percent of a core at the 20 per second limit). The cost that matters is the open port and its parser (T-147). NOT measured: real multicast on a LAN, Wi-Fi, other OS, the real tag layout, the PowerShell read in the daemon.

Hard rule 1 amendment: APPLIED to threat-model.md section 8 (decision D-lan-discovery-go, 2026-12-20, owner order). A NEW exception, not an extension of the introduction-window one: while discovery is active on an interface the daemon also holds ONE UDP wildcard socket on one fixed port (answers gated by the source subnet of the active interfaces, not by the interface of arrival; an overlapping non-active subnet refuses the interface), receiving datagrams of at most 256 bytes parsed by one pure function with a fixed layout; a tagged datagram acts only when its tag verifies against the pair secret of a registered, non-revoked peer and then only produces an address hint or one answer no larger than the request; the one unauthenticated datagram, a 64-byte scan, is answered with at most 64 bytes carrying the TCP peer port, the machine name and a key fingerprint prefix; every other unverified datagram is dropped with no answer; the sockets are never reached by the local API and never carry a command, a document or a secret. Nothing active: no UDP socket. Reversible: delete the service. Rules 4, 5, 6, 8, 11 hold.

## 9. Network realities

| Case | Behaviour |
|---|---|
| Several interfaces (192.168.x, 172.x vEthernet, 100.x tailscale) | ONE socket bound to the wildcard address (a socket bound to a unicast address does not receive broadcast on Linux and macOS: UNVERIFIED here), a group membership and a send interface per active interface, the on-link check restricts sources to the active subnets (NOT per interface of arrival: an active interface whose subnet overlaps a non-active one, e.g. a Public Wi-Fi on the same 192.168.1.0/24, is skipped with the reason, N2); each announce carries only the address of the interface it leaves by; virtual adapters skipped by name AND by MAC prefix (Hyper-V, VMware, VirtualBox, Docker): a heuristic, an adapter with an innocent name and another prefix is not recognised, so every interface used is printed. No discovery over Tailscale (no L2 multicast). Which interface the OS uses for a multicast send is UNVERIFIED on Windows with several adapters (`setMulticastInterface` is set explicitly) |
| Windows firewall | Inbound UDP to `node.exe` prompts or is dropped; we only print the fix. Handling of a unicast answer to a multicast scan is UNVERIFIED |
| Wi-Fi client isolation, guest Wi-Fi, full-tunnel VPN blocking the subnet | Nothing delivered: indistinguishable from "nobody there"; status and join errors name it |
| Sleeping Wi-Fi machine | Does not announce; Wake-on-LAN (decision 62) stays |
| Two daemons on one host (tests) | `reuseAddr`; tests inject sockets and never bind the real port |
| IPv6 | Later; needs `--peer-host ::` |

## 10. Test plan (TDD, P-7)

1. Core, pure: codec round trip and every bound (truncated, 257 bytes, bad magic, version, unknown type, bad family); fixed tag vectors; sender and recipient swapped and a reflected own announce refused; window -1, 0, +1 accepted, +2 refused with the skew message; nonce replay; payload address different from source; source off-link; revoked peer ignored; rate buckets; hint table caps (4 per peer, 10 min) and destination rules; scan: exactly 64 bytes with zero padding, answer at most 64 bytes and never larger than the scan, one answer per source per 2 s; name 1 to 32 characters; fingerprint prefix field.
2. Activation (7): every row of the table, with category maps (Private, Domain, Public, unknown, malformed JSON loud), `off` beats an open window, window opens and closes the active set.
3. Privacy: announces and queries hold no uuid (raw or hex), name or hostname; two windows give different tags; padding makes 1 and 7 peers the same size; no PIN in any datagram, log, error or status (word-boundary grep).
4. Service with an in-memory bus of fake sockets (per-interface delivery, loss, duplication, reorder, spoofed source, injected clock): A and B hear each other; a stranger gets no announce or query answer (only the scan answer, name and port); replay from another source refused; flood answers nothing and logs once; disabled factory never called; bind error gives `ACTIVE BUT NOT LISTENING` with the cause; status lines.
5. Address order: `--address`, pinned, discovered, signed, remembered; a dead pinned address then a good hint; a hint never written to `peer-records.json`; the used hint is printed.
6. Use B: `join` with 0, 1, 2 answers, duplicates collapsed, cap 16; the list shows name, address, short fingerprint; `admin invite` prints the same fingerprint as the join list for one key (one shared formatter), never as a required step; `join --via` and `peer connect --address` still work and send no datagram (never deprecated); nothing is picked without an answer, even with one candidate; no TTY refuses; zero answers is a loud error naming causes and `--via`; `--via` sends no datagram; the PIN prompt follows the pick; server: zero proof bytes counts no failure (closed or late), one byte counts one, 3 empty connections do not close a window, 3 bad proofs do.
7. CLI: `discovery enable|disable|scan|view` output, `--json`, help forms, damaged `discovery.json` loud; `machine status` line.
8. `npm test` sends nothing to a network. A manual `npm run test:lan` with real UDP between two real machines is NOT part of `npm test` and needs the user's approval.

9. Security review additions (built, red first unless noted): scrypt formula test, no equality with the v2 HKDF, one measured derivation between 100 ms and 5 s; v2 joiner refused with "update both machines"; a failed persist or a refused hint is logged and does not stop the service; discovered.json re-checked when read (loopback, link-local, expired, over 4 per peer); candidate list: 2 per source IP, off-link and unusable sources dropped, `omitted` counted; receiver: source and magic checked before any rate token, bounded tables evict one entry (no clear), bytes >= 0x80 refused in a name; answer jitter; per-address cap on pending connections; zero-byte rule on the decrypted stream; damaged discovery.json closes the socket and says so; MAC prefixes of Hyper-V, VMware, VirtualBox and Docker. NOT unit-tested: the real `dgram` socket, the 2 s and 60 s timers of `start()`, the real PowerShell read.

## 11. Phasing

| Release | Content |
|---|---|
| D-1 | Core `discovery.ts` and tests (no I/O) |
| D-2 | `discoveryService.ts`, `discovery` group, status line, `discovered.json`, address order for `run`, `ping`, `list` (use A), activation including the invite window |
| D-3 | Server change (zero-byte connections not counted), CLI scan, scan answer, `join` with no `--via` (list, pick, PIN), `admin invite` output (use B) |

IPv6 later. A two-real-machine rehearsal (Windows, macOS, Linux, Wi-Fi and Ethernet) gates "done".

## 12. UNVERIFIED (read before building)

- Every OS-level behaviour: multicast and broadcast delivery on Windows 10, macOS, Linux, Wi-Fi APs, IGMP snooping; firewall prompts and whether the TCP prompt covers UDP; `setMulticastInterface` with several adapters; `reuseAddr` semantics per OS.
- Whether the group `239.255.47.21` or UDP 47921 collides with other software on the user's LAN; clock skew in practice (window +-1 minute).
- Measured only on loopback, Windows 10, Node 24; no real LAN traffic was sent.
- 7.1: enum values 0 and 2, "Unidentified network" behaviour, `networkInterfaces()` names equal to `InterfaceAlias`, which profiles the `node.exe` prompt ticks; Linux categories (macOS has none, see section 5 mode table).
- 6.1: that the server logs nothing else for a zero-byte connection; the 63 and 0.7 margins (16 cores) are computed from one measurement on one machine, not measured; an attacker with a GPU or a much faster core is not modelled.
- A wildcard-bound UDP socket with `addMembership` per interface and `setMulticastInterface` before each send: behaviour per OS UNVERIFIED (never run on a real LAN).

## 13. Decided (no open question)

Decision D-lan-discovery-go (2026-12-20, user order): no typed join code; join lists and the user picks, then the 4-digit PIN; names announced; T-151 NOT accepted as free: scrypt stretch (6.1), residual stated there; rule 1 amendment applied; default ON on Private or Domain interfaces (Windows) and during an open invite window, else OFF until `machine discovery enable`; no interface confirmation; custom protocol over mDNS; IPv4 first; hints in `discovered.json`; no firewall automation; `discovery` group. Reverse: change this section and the defaults before release; the feature is one module. NOT built (later): `--on <cidr>`, IPv6, a Machines page line.
