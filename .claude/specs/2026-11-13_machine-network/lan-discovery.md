# LAN discovery: machines find each other without typing an IP

**Status:** SPEC ONLY, PROPOSED, nothing built (decision 185, threat rows T-147 to T-155). Request: user, 2026-12-20 ("je veux éviter de devoir trouver les ip, donc un broad/multicast c'est ca ?"; "le but est juste de trouver des ip/port, pour faciliter le join, rien de plus"; corrected the same day: the scope is the MACHINES OF THE MACHINE NETWORK, not only open `admin invite` windows). Scope: find the `ip:port` of the network's machines, for `join`, `peer connect`, `run` and any other address, and NOTHING else (no name, no state beacon, no other feature). Reopens decision 150 (superseded: "no own LAN discovery, a UDP receive socket would be a third listener"): the reason stands, so the build needs the hard rule 1 amendment of section 8 confirmed by the owner (hard rule 10). Builds on: relay-free.md (4, 10), peer-fallback.md Part 1 (address hints), threat-model.md hard rules 1, 4, 5, 6, 7, 8 and T-33, T-34, T-85, T-86.

**Revised 2026-12-20 after four challenges by the user** (cost of a UDP socket: section 8, measured; LAN-scan leak: section 6; PIN residual: section 6.1, one join code carrying the introducer fingerprint (user order, no human comparison); public networks: section 7.1). The only open decision left is question 1 of section 13.

## 1. Answer

Yes: LAN discovery is a UDP datagram sent to a multicast group or a broadcast address that every machine of the subnet can receive. Nothing in Node does it for us (`node:dgram` only, no mDNS API; no dependency is added). Recommended: a tiny protocol of our own (section 4), not mDNS (section 3). It yields ADDRESS HINTS only: trust stays mutual TLS with pinned keys (decision 47), so a wrong or hostile hint can only fail or slow a connection.

## 2. Goals and non-goals

| Goal | Non-goal |
|---|---|
| (A) Enrolled peers learn each other's CURRENT LAN address with no relay and no typed IP (DHCP change, `peer connect` pinned address gone stale, machine added with `join --via` that knows only the introducer: the OTHER-peers gap of relay-free.md 10) | Trust, enrolment or any right from a datagram (hard rule 4: a hint creates nothing) |
| (B) A NEW machine, not enrolled, finds the machines of the network: `machine join` asks for the join code, scans, and talks only to the machine whose TLS key matches the fingerprint in the code (no list, no pick) | Names, uuids, state (window open or not) or a list of machines readable by a stranger beyond `ip:port` |
| Silent for strangers: an unauthenticated datagram gets no answer, except the fixed scan of (B), which gets address and port only | Crossing routers, NAT, VPN overlays (relay or `--address`, connectivity.md S5, S6) |
| Loud state: on, off, listening, blocked-or-silent, each with the fix | DNS-SD / `.local` publication for other tools; opening or editing the firewall (hard rule 7: never elevated); a Machines page line (not asked) |

## 3. Mechanism comparison

| | mDNS / DNS-SD (UDP 5353, 224.0.0.251, ff02::fb) | Custom UDP announce and query (section 4) |
|---|---|---|
| Node support | None native: DNS wire codec by hand or a new dependency | `node:dgram`: `addMembership`, `setMulticastTTL`, `setMulticastLoopback`, `setMulticastInterface`, `setBroadcast`, `reuseAddr` (Node docs, not run here; the only UDP code today is the Wake-on-LAN sender, `wakeSender.ts`, send-only) |
| Pre-authentication parser | DNS names with compression pointers (a classic source of bugs), variable records | Fixed layout, at most 256 bytes, no allocation proportional to input |
| Privacy | Instance and host names are plain text, readable by every LAN host and every Bonjour browser | Nothing but an address, a port, a random nonce and per-peer tags (section 4) |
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

Types 3 and 4 have their own fixed sizes: scan (4) = magic, type, nonce, zero padding, exactly 32 bytes; scan-answer (3) = magic, type, nonce echoed, TCP port = 16 bytes. The address of an answer is its datagram SOURCE (no payload field, nothing to forge, no other network address can leak). An answer is always smaller than the scan: no amplification.

Tag for recipient R from sender S: `HMAC-SHA256(K(S,R), "machine/discovery/v1" | type | S uuid | R uuid | window | nonce | address | port)` cut to 16 bytes, `K = HKDF-SHA256(pair secret of S and R, "machine/discovery-key/v1")`. Same primitives as the pair proof (`proofFor`, `channel.ts:68`), no new crypto (decision 47), key separated from the pair proof. A stolen admin key can recompute every pair secret (T-36), so it can also forge hints: same power as today, bounded to hints.

What is NOT in a datagram: uuid, name, hostname, key id, key, policy mode, version, window state, any secret or PIN. Per window and nonce the tags are fresh, so a passive observer sees an IP, a port and 128 random-looking bytes, and cannot link a machine across windows except by its IP.

Receiver, in this order, each step silent on failure and counted: size and layout; rate (global 20 per second, 5 per second per source, token buckets); source is on-link (inside a subnet of a local interface; `rinfo` carries no interface, so subnet membership is the check); then by type. Types 1 and 2: address in payload equals source; for each trusted non-revoked peer P compute the tag P to me and compare in constant time; window within +-1 of now (a valid tag outside it is reported as "clock of P differs by about N min", A-5, never silently ignored); nonce not seen (cache 1024 entries); own nonce ignored (multicast loopback off). Type 4: exact size and zero padding, then ONE answer (type 3) to the source, at most one per source per 2 s (the group and broadcast copies of one scan collapse into one answer), no HMAC. Cost per datagram: at most (peers) HMACs.

Announce: at daemon start 3 times (0, 2, 6 s), then every 60 s with up to 10 s jitter, and when the address set changes. Query (type 2): "I look for P": one tag, sent by `discovery scan` and by a failing `run` or `ping`; the peer answers with ONE unicast announce to the source, at most one per source per 10 s, never larger than the query (no amplification; a query that fails verification gets nothing, no oracle).

## 5. Use A: enrolled peers

- The daemon keeps hints in memory and in `<configDir>/discovered.json` (uuid, host, port, `seenAt`, no secret, written atomically, 0600), at most 4 per peer, life 10 minutes, so a `machine run` process without a daemon of its own still benefits.
- Destination rules of T-33 apply (`destinationProblem`: no loopback, unspecified, link-local); a hint never replaces a signed record and is never written to `peer-records.json` (rollback guard of T-33 untouched).
- Order of addresses: `--address`, pinned (`connections.json`), discovered (at most 2 tried, heard in the last 10 minutes), signed relay record, remembered record. Deviation from the unsigned-hint rule of peer-fallback.md (hints after every signed address): a stale record costs `CONNECT_TIMEOUT_MS` = 3 s per dead address (`peerAddresses.ts:244`), and a discovered hint is authenticated by the pair secret and fresh, unlike an unsigned one. Each use is printed once: `[info] mac-m2: 192.168.1.20:47921 found on the LAN 14 s ago`.
- The tag authenticates the SENDER as that peer (pair secret), so a hint is stronger than the "unsigned hint" of peer-fallback.md, and weaker than a signed record only in that it is not replayable proof of a seq.
- Closes the other-peers gap of `join --via` for the LAN: after approval the new machine and each peer hold a pair secret (the `peer` documents), so each can recognise the other's datagrams. Before the `peer` document is installed on a peer, that peer cannot recognise the new machine (peer-fallback.md S-1).

## 6. Use B: a new machine finds the machines of the network

No secret exists on the new machine, so nothing it sends can be authenticated, and it cannot recognise a machine by a tag. Minimal design: scan and answer, address and port only, never a beacon.

1. Every daemon of a network with discovery enabled answers a type 4 scan with a type 3 answer, whether or not an introduction window is open. The answer is `port` only; the address is its source. No name, uuid, key, PIN, window state or count. A machine without discovery enabled (default) answers nothing.
2. `machine join` with no `--via` (and no relay named or stored), or `machine join --discover`: it first asks for the join code (6.1, hidden prompt), then the CLI process itself sends the scan on every eligible interface (group and broadcast, source port ephemeral, no daemon needed) at 0, 0.5 and 1.5 s and listens 3 s. It keeps answers whose nonce matches, deduplicates by `ip:port`, at most 8.
3. No list, no pick, no comparison: the CLI opens a TLS connection to each candidate (in parallel, at most 8), reads the server key from the HANDSHAKE and sends the PIN proof only to the one whose `keyId` prefix equals the fingerprint in the code (6.1); the others are closed with zero bytes. Then the unchanged flow (security code, admin signature). Nothing matches: the error names the causes (discovery off on the introducer, no open window there, another LAN, wrong code) and the fix (`admin invite` again, `--via <host:port>`, `machine discovery enable` there).
4. `machine admin invite` prints its address(es) and the join code (6.1) instead of the bare PIN, with the exact `machine join` to run (`--via <host:port>` stays valid and uses the same code), and one more line when discovery is off on it: `LAN discovery is off on this machine: the joiner will not find it; give --via <host:port> or run machine discovery enable`.

### The scan leak (user challenge 2: "a TCP scan finds the same ports")

Verdict: AGREE for the default port, with two small differences. Any LAN host that scans learns the `ip:port` of every machine with discovery enabled, and how many. A TCP connect to one port (47921) across a /24 is 254 connects, so on the default port the list is the same (T-34). What the UDP answer adds: (a) the port is learned in one packet whatever it is (a TCP scan of a non-default port needs up to 65,535 connects per host); (b) certainty that it is a machine daemon with discovery on, not just an open port. It adds no identity (no name, uuid, key, window state). That is why the scan is answered only when the owner enabled discovery, and why this leak is not a reason to refuse use B. Kept in T-152.

### 6.1 The PIN residual and the fingerprint check (user challenge 3)

The user asked: "3 tries max, no? otherwise you broke something". Reviewed in the code; the 3-try cap holds against the REAL introducer, and the design is not broken:

- The joiner sends its 33-byte proof FIRST (`exchangeProofs`, `channel.ts:245`: the client writes its proof, then reads). The proof is HMAC-SHA256 over a TLS exporter value of THAT session, keyed by the PIN-derived secret (`proofFor`, `channel.ts:68`).
- The real introducer counts every proof that does not verify (`authenticateGuest`, `channel.ts:347-372`; `proofFailed`, `introduction.ts:192`) and closes the window at the 3rd (`INTRODUCTION_FAILURES_TOTAL = 3`). A guess costs one proof, so against the real introducer an attacker has 3 guesses in 10,000.
- The offline test exists ONLY when the joiner sends its proof to someone who is not the real introducer: a man in the middle, or a fake introducer the joiner was attracted to. That host holds one proof over its own session and tests the 10,000 PINs locally, no cap. This is T-86's accepted residual. Discovery makes the attraction cheap (any LAN host can answer a scan with its own address: T-151); before discovery it needed a MITM or a user typing a wrong address.
- The joiner does not check who it talks to: `connectAsGuest` (`channel.ts:466`) accepts any server key, "the key of the listener is NOT checked against anything"; only the PIN proof from the server authenticates it.

What the attacker gains with the PIN (code reading, not a test):

| Attacker | Gets | What stops it |
|---|---|---|
| Fake introducer F toward the joiner N | A valid server proof, so N sends its candidacy (name, hostname, public key, random) and waits. F then sends an approval signed by an admin key of its own: N pins an admin key ONLY from the approval (`enroll`, `join.ts:541`), after the security code is shown and `[y/N]` answered | The code is compared against the REAL admin machine, which shows a code only after approving a candidate; F's candidacy never reached it, so there is nothing to match. A user who answers `y` anyway pins F's admin key: N joins F's network (the worst case, and the one the fingerprint check removes) |
| F toward the real introducer T, as N | A candidacy at T's window with the name F chooses (T's window is still open and its failure count untouched), and the slot (the real N then gets `slot-taken`) | The admin signature after `machine admin approve`, which shows name, hostname and ADDRESS of the candidate: an address different from the joiner's is the cue. The security code does not help here (it is compared on the joining side, which F controls). A distracted admin who approves signs F into the network |
| Either | No right: no admin signature is forged, the pinned admin key of enrolled machines is untouched, TLS pins stay | Hard rule 4 |

Recommended design (user order 2026-12-20: no human comparison, one step): the join code carries the introducer's TLS key fingerprint and the joiner checks the server key before it sends any proof.

1. `admin invite` prints ONE join code instead of the bare PIN, once, on stderr (the same rule as the PIN today: `--json`, audit, logs and errors carry none of it): `Join code: 4821-A1B2-C3D4-E5F6-0718-37`. Format: group 1 = the 4 PIN digits; groups 2 to 5 = the first 16 hex characters of `keyId(server public key)`, uppercase (2^64 to grind; 8 hex would be 2^32, within reach of one machine in hours to days, order of magnitude, NOT measured; the server key is readable by any LAN host and never changes, so grinding can start early); group 6 = two check characters: a decimal check digit of the PIN (Luhn, mod 10) then one hex character for the fingerprint (nibbles weighted 1, 3, 5, ... mod 16). Input is case-insensitive, dashes and spaces optional. The server key id comes from the machine's own identity public key (`exportMachineInfo` yields it in `joinVia.ts`; not read in `adminInvite.ts` yet).
2. The code is checked before anything is sent: wrong length or a character outside 0-9 and A-F names the length or the position; a failing PIN check says `the first group (the PIN) does not match its check digit: read it again`; a failing fingerprint check says `groups 2 to 5 (the machine fingerprint) do not match their check character: read them again`; both say both. Each check catches every single-character error, most transpositions (not guaranteed: it is a typo guard, not security). A bare 4-digit PIN is refused with the fix (`use the join code printed by machine admin invite`), never accepted without the fingerprint (no silent fallback): it replaces the PIN prompt of decision 179 (core `parseJoinCode` next to `parseIntroductionPin`; the page card of the Candidacies page shows the code).
3. `machine join` prompts for that one code (hidden prompt, never a flag or an environment variable). With no `--via` it scans and picks the candidate by fingerprint (section 6, steps 2 and 3); with `--via host:port` it connects to that address. Either way, ONE connection: after the TLS handshake `connect` already holds the presented key (`peerKeyOf`, `channel.ts:519`) before `exchangeProofs` (`channel.ts:245`, the client writes its proof first): `connectAsGuest` gets `expectedServerKeyId`, compares it with `keyId(presented).slice(0, 16)` and on a mismatch fails with `pin-mismatch` and writes NOTHING; on a match the proof goes out on the same connection.
4. Effect, from the code: a fake introducer, a forged scan answer and a MITM that terminates TLS all present a key other than the real one; the fingerprint differs; the joiner sends no proof, so no offline guess, no candidacy, no approval under a foreign admin key, and the fake-joiner path loses its PIN. The offline-guess residual of T-86 disappears, for typed `--via` too (no discovery needed), for a joiner who typed the code from the real introducer's output. Remaining assumptions: the user reads the code from the real `admin invite` output (a code given by an attacker names the attacker's key and PIN: the phishing class of any secret), nobody else reads the code over the user's shoulder (it holds the PIN, as today), a 2^64 grinding is out of reach. A PAKE would give the same without the assumption and stays rejected (decisions 47, 179). A joiner's identity key goes to every probed candidate in its TLS client certificate (a public key, no secret; at most 8 hosts): accepted.
5. User cost: one code (22 characters, typed or pasted once) instead of a PIN, no list, no comparison, one handshake per candidate (about one round trip on a LAN, 3 s timeout).

Server change kept (user order): a connection that sends no proof is counted as a failed proof today (`authenticateGuest` catch: `onProofFailed('closed-early' | 'late')` then `proofFailed`, `channel.ts:364`), so a mismatch close, a probe or a typed wrong address that reaches another machine with an open window would burn one of its 3 tries. The server counts a failure only when at least one proof byte arrived: a connection that closes or times out with zero bytes counts nothing (a pending slot is held at most 3 s, `maxPending` unchanged). Guessing is unaffected (a guess is at least one byte) and a neighbour can no longer burn a window with 3 empty connections (T-85 denial gets smaller). Change in `channel.ts` and `channelGuest.test.ts`; hard rule 1 text ("reads exactly one 33-byte proof frame") is unchanged.

## 7. Settings, CLI, status line

- Default OFF (decided, section 13). `<configDir>/discovery.json` `{ v: 1, enabled, subnets? }`, local and unsigned like `hold-limits.json`: never read from a peer, a request or a policy (T-64 pattern). A same-user process can flip it (A-3): it only turns a hint channel on.
- `machine discovery` (bare group: read-only view, decision 66): state, interfaces and subnets used, and the table of peers heard (name, address, age, via). `machine discovery enable [--on <cidr>]...` / `disable` / `scan [--json]` (sends queries, prints who answered and who did not; `--json` stable). `machine peer connect` and `run` need no new flag. Help in the four forms of decision 66.
- Interfaces: non-internal, IPv4, not link-local, name not matching the virtual heuristic (`VIRTUAL_NAME`, `addressDiscovery.ts:24`: docker, vEthernet, tailscale, wg, tun...), and inside `--on` when given. `enable` prints the exact list ("192.168.1.20 (Ethernet), 172.22.0.1 (vEthernet skipped)") and says it cannot know whether a network is trusted: names and ranges are a heuristic, a hotel network may reuse 192.168.1.0/24. Public or hostile network: `machine discovery disable` (immediate, sockets closed).
- Network category (section 7.1) is applied on top of this list: a non-private network is skipped and named.
- Status, one line in `machine status` (and in `--json`), daemon log at start, same words:
  - `discovery: off (enable it: machine discovery enable)`
  - `discovery: on, UDP 47921 on 192.168.1.20; heard 2 of 3 peers in the last 10 min`
  - `discovery: ON BUT NOT LISTENING: <bind error>` (port in use, no eligible interface, no multicast route), with the fix
  - `discovery: on, nobody heard in 10 min`: it cannot tell "nobody announces" from "a firewall drops inbound UDP 47921" or Wi-Fi client isolation, so the line names all three. Sharper diagnostic from data we have: the reachability probe (T-49) says a peer answers on TCP; if it is reachable yet never heard, the line says "reachable by TCP but silent on discovery: discovery is off on that machine, or UDP 47921 is blocked on one side". `discovery scan` prints the same per peer.
  - Clock: `peer mac-m2 clock differs by 7 min: its announces are ignored (T-26 class)`.
- Joiner with no answer: no machine of the network answered; causes: discovery off on the introducer (default), no daemon running, UDP 47921 blocked on the introducer, Wi-Fi client isolation or guest network, a VPN that blocks the local subnet, another subnet; fix: `machine discovery enable` on the introducer or `--via <host:port>`.
- Firewall: no rule is ever created (hard rule 7). `enable` prints the per-OS note (Windows: allow `node.exe` on the network profile in use, inbound UDP 47921; macOS: allow incoming connections for `node`; Linux: `ufw allow 47921/udp` or firewalld equivalent). UNVERIFIED: whether the prompt created by the TCP listener already covers UDP on Windows.
- Parity (app-module-parity.md): enable, disable and scan stay CLI; no page line (not asked).

### 7.1 Public versus private networks (user challenge 4)

Verified on THIS machine (Windows 10 Pro 10.0.19045, 2026-12-20, read-only `Get-NetConnectionProfile`):

| InterfaceAlias | NetworkCategory | Address | Note |
|---|---|---|---|
| Ethernet | Private (1) | 192.168.1.220 | IPv4Connectivity Internet, DomainAuthenticationKind None |
| Tailscale | Private (1) | 100.100.213.82 | IPv4Connectivity LocalNetwork |
| vEthernet (Default Switch), vEthernet (nat) | NO PROFILE returned | 172.26.32.1, 172.22.160.1 | adapters are Up and virtual, yet absent from the list |
| Wi-Fi, Bluetooth, `Connexion au reseau local*` | no profile | link-local 169.254.x | disconnected |

Observations: (1) a Windows category exists per connection and can be read without elevation; one call took 0.34 s. (2) It does NOT exclude VPNs: Tailscale is Private, so the name heuristic (`VIRTUAL_NAME`) stays. (3) A virtual adapter can have no profile at all: "no profile" must be handled, not assumed Public. (4) The profile `Name` is localized (here French, "Reseau 2"): match on `InterfaceAlias` and the numeric category, never on a name. (5) The Windows firewall has Domain, Private and Public profiles, all enabled here.

How the daemon reads it (Windows): a child process `powershell -NoProfile -Command "Get-NetConnectionProfile | Select InterfaceAlias,NetworkCategory | ConvertTo-Json -Compress"`, JSON parsed by the pure core, the process spawned only when the address set changes (not every announce), no visible window (`windowsHide`). Mapping of `InterfaceAlias` to the `os.networkInterfaces()` key: expected equal (both show "Ethernet", "Tailscale"); NOT verified for `networkInterfaces()` itself (an inline script was not run), to be tested at build. Enum values 0 Public, 1 Private, 2 DomainAuthenticated: only 1 observed here, 0 and 2 from the PowerShell documentation, UNVERIFIED. A native API (`INetworkListManager`) needs a native module: not considered, no new dependency.

Failure modes, none silent: `powershell` missing or blocked by policy; no profile for the interface (as for vEthernet above); "Unidentified network" (Windows treats it as Public by documentation, UNVERIFIED here); domain-joined machine on its domain (category 2, treated as private); the category changes while the daemon runs (a new Wi-Fi): re-read on the next address-set change, the status line says when an interface was dropped.

macOS and Linux: NOTHING verified here. The repo only uses `nmcli device status` for Wake-on-LAN advice (`README.md:312`, `wakeInfo.ts:53`), nothing on zones. Unverified claims: macOS exposes no public/private flag for a network (the user's remark, not checked); on Linux NetworkManager may carry a firewalld zone per connection (`nmcli -f connection.zone`) and firewalld has zones such as `public` and `home`, but many distributions run neither. So no category can be assumed there.

Recommended rule:

1. Eligible interface = the list above AND, where the OS gives a category, category Private or DomainAuthenticated. `--on <cidr>` is the user's explicit override and wins over the category; `enable` prints that it did.
2. Windows, category Public: skipped and named (`172.x vEthernet skipped`, `Wi-Fi "Cafe" is Public: set it to Private in Windows settings, or use --on <cidr>`).
3. Windows, category UNKNOWN (no profile, powershell failed, output unparsable): the interface is skipped AND `enable`, `status` and the daemon log say `category unknown: <cause>`; never treated as private, never silent.
4. macOS and Linux (no verified signal): `enable` prints the interface list with `category: not detectable on this OS` and asks NO question (user order 2026-12-20: friction). The printed list is information only. Justification for dropping the confirmation: it protected only against attraction by a forged answer, which the fingerprint check (6.1) now makes harmless; what remains is the exposure of T-152 (an `ip:port` and a parser on a hostile LAN), and the control for it is `discovery disable` and the status line, which names the interfaces in use. Residual accepted: `discovery.json` persists, so a laptop enabled at home still answers on a cafe network on macOS and Linux until disabled (on Windows the Public category stops it).
5. Status line names each skipped interface and why.

This narrows the exposure (hotel or cafe networks default to Public on Windows) but is not a trust proof: a home network mislabeled Private is still eligible, and the firewall prompt of `node.exe` on Windows already offers profiles separately (UNVERIFIED which are ticked by default).

## 8. Daemon design: one place

- Pure, `packages/machine-core/src/discovery.ts` (no I/O): codec, tag, window and nonce rules, rate buckets, hint table, interface eligibility from an injected `networkInterfaces` shape, scan and answer, status derivation. P-7.
- I/O, `packages/machine-cli/src/discoveryService.ts` next to `wakeSender.ts` (the only UDP code today): one `DiscoverySocket` interface (bind, join, send, close, on-message; same injected-socket pattern as `WakeSocket`), real `dgram` behind it. Created by the daemon after the peer listener, closed with it, exposes `hints(uuid)`, `status()`, `scan()`. `machine-transport` is untouched (TCP and TLS only).
- Disabled: the factory is never called, no socket exists, behaviour byte-identical to today (tested).
- One-shot CLI scan (`discovery scan`, `join`) uses the same service with an ephemeral source port and no group membership.

Cost of listening (user challenge 1), measured ONCE on this machine, 2026-12-20 (Node v24.22.1, Windows 10, loopback only, one short run, throwaway script deleted):

| Measure | Result |
|---|---|
| RSS before the socket / after bind + multicast membership / after 5 s idle | 60.8 / 61.2 / 61.7 MB (about +0.4 MB for the socket, +0.5 MB over 5 s idle) |
| CPU time of 5 s idle | 0 us user, 0 us system (below the Windows accounting resolution, so "not measurable", not "exactly zero") |
| 1000 datagrams of 256 bytes, sent from a second socket in 814 ms | 1000 received, 0 lost; RSS 63.7 MB afterwards (+2 MB, allocator, not a leak test) |
| Handler cost per datagram: size and magic check + 7 HMAC-SHA256 tags of 40 bytes | mean 18.2 us (about 18 ms for the 1000) |

Reading: an idle UDP socket is below noise. At the design limits (20 datagrams per second, 8 tag slots) the handler uses about 0.4 ms of CPU per second, 0.04 percent of one core. The cost that matters is the open port and its parser (T-147), not CPU or RAM. NOT measured: real multicast on a LAN, Wi-Fi, other OS, the HMAC cost with the real tag layout (the test used a 40-byte message), the PowerShell category read in the daemon.

Hard rule 1 amendment, PROPOSED (not applied to threat-model.md section 8; rule 10: the owner confirms first). It is NEEDED and is a NEW exception, not an extension of the introduction-window one of relay-free.md 3.3: discovery runs with no window open, and the rule says "exactly two listeners". Append to rule 1: "Exception (decision 185): only while the owner has enabled LAN discovery on this machine (`discovery.json`), the daemon also holds UDP sockets on one fixed port, which receive datagrams of at most 256 bytes parsed by one pure function with a fixed layout; a tagged datagram acts only when its tag verifies against the pair secret of a registered, non-revoked peer, and then only produces an address hint or one answer no larger than the request; the one unauthenticated datagram, a 32-byte scan, is answered with 16 bytes carrying the TCP peer port and nothing else; every other unverified datagram is dropped with no answer; the sockets are never reached by the local API and never carry a command, a document or a secret. With discovery off no UDP socket exists." Reversible: delete the service. Rules 4, 5, 6, 8, 11 hold: a hint or an answer grants nothing, the relay is not involved, the TLS pin and pair proof still decide, no secret in a datagram or log, nothing sealed is sent.

## 9. Network realities

| Case | Behaviour |
|---|---|
| Several interfaces (192.168.x, 172.x vEthernet, 100.x tailscale) | One socket per eligible interface bound to its address; each announce carries only that interface address; virtual and VPN names skipped by default, `--on` overrides. No discovery over Tailscale (it carries no L2 multicast). Which interface the OS uses for a multicast send is UNVERIFIED on Windows with several adapters (`setMulticastInterface` is set explicitly) |
| Windows firewall | Inbound UDP to `node.exe` prompts or is dropped; we only print the fix. Windows Firewall's handling of a unicast answer to a multicast query (used by the CLI scan) is UNVERIFIED |
| Wi-Fi client isolation, guest Wi-Fi | Nothing is delivered between clients: indistinguishable from "nobody there"; the status line names it |
| Full-tunnel VPN that blocks the local subnet | Same, silent |
| Sleeping Wi-Fi machine | Does not announce; Wake-on-LAN (decision 62) stays the way to reach it |
| Two daemons on one host (tests) | `reuseAddr`; tests inject sockets and never bind the real port |
| IPv6 | Later; needs `--peer-host ::`; global and ULA addresses only |

## 10. Test plan (TDD, P-7)

1. Core, pure: codec round trip and every bound (truncated, 257 bytes, bad magic, version, unknown type, bad family); fixed tag vectors; sender and recipient swapped and a reflected own announce refused; window -1, 0, +1 accepted, +2 refused with the skew message; nonce replay; address in payload different from source; source off-link; revoked peer ignored; rate buckets (global, per source), one log line per minute; hint table caps (4 per peer, 10 min), destination rules; interface eligibility from fake `networkInterfaces` (docker, vEthernet, tailscale, link-local, loopback, `--on`); scan: only exactly 32 bytes with zero padding, answer 16 bytes and always smaller than the scan, one answer per source per 2 s.
2. Privacy: for random identities no datagram holds the uuid (raw or hex), name or hostname; two windows give different tags; padding makes 1 and 7 peers the same size; the scan answer holds only magic, type, nonce, port; no PIN in any datagram, log, error or status (word-boundary grep, as relay-free.md 7).
3. Service with an in-memory bus of fake sockets (per-interface delivery, loss, duplication, reorder, spoofed source, injected clock): A and B hear each other; a third machine with no pair secret gets no announce or query answer (only the scan answer); replay from another source refused; flood over the rate limit answers nothing and logs once; query answered once per source per 10 s, never larger than the query; disabled factory never called (a scan then gets zero bytes); bind error gives `NOT LISTENING` with the cause; status for off, listening, silent (with and without a TCP-reachable peer).
4. Address order: `--address`, pinned, discovered, signed, remembered; a dead pinned address then a good hint; a hint never written to `peer-records.json`; the used hint is printed.
5. Use B: an enrolled machine answers a scan with a window closed and with one open, identically (no window state on the wire); `join` with 0, 1, 2 answers, duplicates from group and broadcast collapsed, cap of 8; no list and no question: only the candidate whose handshake key matches the code receives the proof; 0 match is a loud error naming causes and `--via`; no TTY refuses; `--via` sends no datagram; `admin invite` prints the discovery-off line.
5b. Join code and fingerprint (6.1): code round trip (generate, parse); every single-character error in the PIN part and in the fingerprint part is detected and names the right part; wrong length, bad character (position named), lowercase and missing dashes accepted, bare 4-digit PIN refused with the fix; `connectAsGuest` with `expectedServerKeyId` fails with `pin-mismatch` BEFORE any proof (assert zero bytes written); a forged scan answer pointing to a host with another key gets zero bytes; a MITM terminating TLS (own key) gets zero bytes; fingerprint identical on the invite side and the join side from one key; the server counts no failure for a connection with zero proof bytes (closed or late), counts one with a proof byte; 3 empty connections do not close a window, 3 bad proofs do; no code, PIN or fingerprint-with-PIN in any log, audit, `--json` or error (word-boundary grep).
5c. Category (7.1), pure with injected `Get-NetConnectionProfile` JSON: Private and Domain eligible, Public skipped and named, no profile skipped with `category unknown`, malformed JSON loud, `--on` wins and is printed; macOS and Linux: interfaces listed with `category: not detectable on this OS`, no question asked.
6. CLI: `discovery enable` prints interfaces, the skipped ones and the per-OS firewall note (platform injected); `--json`; help forms; damaged `discovery.json` is a loud error, never "off".
7. `npm test` unchanged and sends nothing to a network. A manual `npm run test:lan` with real UDP between two real machines is NOT part of `npm test` and needs the user's approval before it runs.

## 11. Phasing

| Release | Content |
|---|---|
| D-1 | Core `discovery.ts` and tests (no I/O) |
| D-2 | Daemon service (IPv4), `discovery` group, status line, `discovered.json`, address order for `run`, `ping`, `list`; use A. Rule 1 amendment confirmed first |
| D-3 | FIRST: join code (`parseJoinCode`, checks, `admin invite` output, hidden prompt), `expectedServerKeyId` in `connectAsGuest`, server change (zero-byte connections not counted), also usable with `--via` with no discovery (6.1). THEN: CLI scan, scan answer, `join` with no `--via`; use B |

IPv6 is a later release, outside this scope. A two-real-machine rehearsal (Windows, macOS, Linux, Wi-Fi and Ethernet) gates "done": multicast delivery, IGMP, firewall prompts and interface choice are UNVERIFIED by construction here.

## 12. UNVERIFIED (read before building)

- Every OS-level behaviour: multicast and broadcast delivery on Windows 10, macOS, Linux, Wi-Fi APs, IGMP snooping; firewall prompts and whether the TCP prompt covers UDP; `setMulticastInterface` with several adapters; `reuseAddr` and `reusePort` semantics per OS (Node `engines` is `>=24`, `package.json:26`; the `reusePort` option name from the Node docs, not checked).
- Whether the user's machines resolve `<name>.local` natively.
- Whether the group `239.255.47.21` or UDP 47921 collides with other software on his LAN.
- Clock skew in practice (window +-1 minute).
- Measured only on loopback, Windows 10, Node 24 (section 8); no real LAN traffic was sent.
- 6.1: that the server logs nothing else for a zero-byte connection; that Luhn plus the nibble check suit a hidden prompt in practice; the exact count of the server change (needs a test first); the 2^32 grinding time (order of magnitude, not measured).
- 7.1: the numeric enum values 0 and 2, "Unidentified network" behaviour, `networkInterfaces()` names equal to `InterfaceAlias`, which profiles the `node.exe` firewall prompt ticks by default; everything about macOS and Linux categories.

## 13. Open question (ONE security decision)

| # | Question | Recommendation |
|---|---|---|
| 1 | Confirm the hard rule 1 amendment of section 8 with the single-code design: a UDP socket while discovery is enabled (default off; on Windows only on Private or Domain networks), the 16-byte answer to the unauthenticated scan, and the join code that carries the introducer's TLS key fingerprint, checked before any PIN proof (6.1), as the condition of use B | Yes; without the amendment nothing here ships (rule 10) |

Decided here, not asked: default OFF (any hostile LAN would see a daemon and parse UDP; `setup`, `join`, `admin invite` and `status` print one line offering `machine discovery enable`); ONE join code (PIN + fingerprint + check characters), no human comparison, no list, no interface-confirmation question (user order 2026-12-20; the T-151 residual disappears with it, 6.1); custom protocol over mDNS; IPv4 first; hints in `discovered.json`; no firewall automation; `discovery` group (the `peer` group is unchanged); scan answered by every enabled daemon with address and port only, never by window state; category rule of 7.1; constants as in section 4.
