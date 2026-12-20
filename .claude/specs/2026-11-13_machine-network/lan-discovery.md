# LAN discovery: machines find each other without typing an IP

**Status:** SPEC ONLY, PROPOSED, nothing built (decision 185, threat rows T-147 to T-155). Request: user, 2026-12-20 ("je veux éviter de devoir trouver les ip, donc un broad/multicast c'est ca ?"; "le but est juste de trouver des ip/port, pour faciliter le join, rien de plus"; corrected the same day: the scope is the MACHINES OF THE MACHINE NETWORK, not only open `admin invite` windows). Scope: find the `ip:port` of the network's machines, for `join`, `peer connect`, `run` and any other address, and NOTHING else (no name, no state beacon, no other feature). Reopens decision 150 (superseded: "no own LAN discovery, a UDP receive socket would be a third listener"): the reason stands, so the build needs the hard rule 1 amendment of section 8 confirmed by the owner (hard rule 10). Builds on: relay-free.md (4, 10), peer-fallback.md Part 1 (address hints), threat-model.md hard rules 1, 4, 5, 6, 7, 8 and T-33, T-34, T-85, T-86.

## 1. Answer

Yes: LAN discovery is a UDP datagram sent to a multicast group or a broadcast address that every machine of the subnet can receive. Nothing in Node does it for us (`node:dgram` only, no mDNS API; no dependency is added). Recommended: a tiny protocol of our own (section 4), not mDNS (section 3). It yields ADDRESS HINTS only: trust stays mutual TLS with pinned keys (decision 47), so a wrong or hostile hint can only fail or slow a connection.

## 2. Goals and non-goals

| Goal | Non-goal |
|---|---|
| (A) Enrolled peers learn each other's CURRENT LAN address with no relay and no typed IP (DHCP change, `peer connect` pinned address gone stale, machine added with `join --via` that knows only the introducer: the OTHER-peers gap of relay-free.md 10) | Trust, enrolment or any right from a datagram (hard rule 4: a hint creates nothing) |
| (B) A NEW machine, not enrolled, finds the machines of the network: `machine join` lists the `ip:port` of every machine of the network that answers; the user picks the introducer and types the PIN | Names, uuids, state (window open or not) or a list of machines readable by a stranger beyond `ip:port` |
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
2. `machine join` with no `--via` (and no relay named or stored), or `machine join --discover`: the CLI process itself sends the scan on every eligible interface (group and broadcast, source port ephemeral, no daemon needed) at 0, 0.5 and 1.5 s and listens 3 s. It keeps answers whose nonce matches, deduplicates by `ip:port`, at most 8.
3. Candidates are listed by address only, never auto-picked (even with one answer), no default (Enter aborts); no TTY refuses and names `--via`. The line above them says: `Pick the machine where you ran machine admin invite; compare with the address it printed. N machines answered; any host of this network can answer.` The user types the PIN as today (hidden prompt, validated before any send), the prompt names the picked address, then the unchanged flow (PIN proof, security code, admin signature). If the picked machine has no open window the existing error says so and names the fix (run `admin invite` there).
4. `machine admin invite` prints its address(es) and the exact `machine join --via <host:port>` as today, and one more line when discovery is off on it: `LAN discovery is off on this machine: the joiner will not find it; give --via <host:port> or run machine discovery enable`. No answer on the joiner: the error names the causes and the fix (section 7), and `--via <host:port>` stays.

What leaks: any host of the LAN can scan and learn the `ip:port` of every machine of the network that has discovery enabled, and how many (the number of answers). It learns nothing about identity or window state (the previous draft that answered only during a window would have told an attacker exactly when to burn the window: dropped). A TCP scan finds the same ports anyway (T-34).

Residual, new (T-151): any LAN host can answer a scan with its own address, and the new machine then sends its PIN proof to it if the user picks it. Today that needs a man in the middle; with discovery it needs only a LAN position, and from one proof the host can test the 10,000 PINs offline (T-86 residual, accepted by the owner for a MITM). Consequences are bounded as in T-86 (candidacy only, no admin signature, security code), but the attacker can then post its own candidacy to the real window. Mitigations: addresses only (the user compares with the invite screen), `admin approve` shows candidate name, hostname and address (exists), 3-failure cap (T-85). A PAKE would close it and stays rejected (decision 47, 179). Owner's call: open question 2.

## 7. Settings, CLI, status line

- Default OFF (open question 1). `<configDir>/discovery.json` `{ v: 1, enabled, subnets? }`, local and unsigned like `hold-limits.json`: never read from a peer, a request or a policy (T-64 pattern). A same-user process can flip it (A-3): it only turns a hint channel on.
- `machine discovery` (bare group: read-only view, decision 66): state, interfaces and subnets used, and the table of peers heard (name, address, age, via). `machine discovery enable [--on <cidr>]...` / `disable` / `scan [--json]` (sends queries, prints who answered and who did not; `--json` stable). `machine peer connect` and `run` need no new flag. Help in the four forms of decision 66.
- Interfaces: non-internal, IPv4, not link-local, name not matching the virtual heuristic (`VIRTUAL_NAME`, `addressDiscovery.ts:24`: docker, vEthernet, tailscale, wg, tun...), and inside `--on` when given. `enable` prints the exact list ("192.168.1.20 (Ethernet), 172.22.0.1 (vEthernet skipped)") and says it cannot know whether a network is trusted: names and ranges are a heuristic, a hotel network may reuse 192.168.1.0/24. Public or hostile network: `machine discovery disable` (immediate, sockets closed).
- Status, one line in `machine status` (and in `--json`), daemon log at start, same words:
  - `discovery: off (enable it: machine discovery enable)`
  - `discovery: on, UDP 47921 on 192.168.1.20; heard 2 of 3 peers in the last 10 min`
  - `discovery: ON BUT NOT LISTENING: <bind error>` (port in use, no eligible interface, no multicast route), with the fix
  - `discovery: on, nobody heard in 10 min`: it cannot tell "nobody announces" from "a firewall drops inbound UDP 47921" or Wi-Fi client isolation, so the line names all three. Sharper diagnostic from data we have: the reachability probe (T-49) says a peer answers on TCP; if it is reachable yet never heard, the line says "reachable by TCP but silent on discovery: discovery is off on that machine, or UDP 47921 is blocked on one side". `discovery scan` prints the same per peer.
  - Clock: `peer mac-m2 clock differs by 7 min: its announces are ignored (T-26 class)`.
- Joiner with no answer: no machine of the network answered; causes: discovery off on the introducer (default), no daemon running, UDP 47921 blocked on the introducer, Wi-Fi client isolation or guest network, a VPN that blocks the local subnet, another subnet; fix: `machine discovery enable` on the introducer or `--via <host:port>`.
- Firewall: no rule is ever created (hard rule 7). `enable` prints the per-OS note (Windows: allow `node.exe` on the network profile in use, inbound UDP 47921; macOS: allow incoming connections for `node`; Linux: `ufw allow 47921/udp` or firewalld equivalent). UNVERIFIED: whether the prompt created by the TCP listener already covers UDP on Windows.
- Parity (app-module-parity.md): enable, disable and scan stay CLI; no page line (not asked).

## 8. Daemon design: one place

- Pure, `packages/machine-core/src/discovery.ts` (no I/O): codec, tag, window and nonce rules, rate buckets, hint table, interface eligibility from an injected `networkInterfaces` shape, scan and answer, status derivation. P-7.
- I/O, `packages/machine-cli/src/discoveryService.ts` next to `wakeSender.ts` (the only UDP code today): one `DiscoverySocket` interface (bind, join, send, close, on-message; same injected-socket pattern as `WakeSocket`), real `dgram` behind it. Created by the daemon after the peer listener, closed with it, exposes `hints(uuid)`, `status()`, `scan()`. `machine-transport` is untouched (TCP and TLS only).
- Disabled: the factory is never called, no socket exists, behaviour byte-identical to today (tested).
- One-shot CLI scan (`discovery scan`, `join`) uses the same service with an ephemeral source port and no group membership.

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
5. Use B: an enrolled machine answers a scan with a window closed and with one open, identically (no window state on the wire); `join` with 0, 1, 2 answers, duplicates from group and broadcast collapsed, cap of 8; never auto-picked, Enter aborts, no TTY refuses naming `--via`; the PIN prompt only after a pick and names the address; `--via` sends no datagram; error text names causes and fixes; `admin invite` prints the discovery-off line.
6. CLI: `discovery enable` prints interfaces, the skipped ones and the per-OS firewall note (platform injected); `--json`; help forms; damaged `discovery.json` is a loud error, never "off".
7. `npm test` unchanged and sends nothing to a network. A manual `npm run test:lan` with real UDP between two real machines is NOT part of `npm test` and needs the user's approval before it runs.

## 11. Phasing

| Release | Content |
|---|---|
| D-1 | Core `discovery.ts` and tests (no I/O) |
| D-2 | Daemon service (IPv4), `discovery` group, status line, `discovered.json`, address order for `run`, `ping`, `list`; use A. Rule 1 amendment confirmed first |
| D-3 | CLI scan, scan answer, `join` without `--via` or with `--discover`, the `admin invite` line; use B, after the owner's answer to question 2 |

IPv6 is a later release, outside this scope. A two-real-machine rehearsal (Windows, macOS, Linux, Wi-Fi and Ethernet) gates "done": multicast delivery, IGMP, firewall prompts and interface choice are UNVERIFIED by construction here.

## 12. UNVERIFIED (read before building)

- Every OS-level behaviour: multicast and broadcast delivery on Windows 10, macOS, Linux, Wi-Fi APs, IGMP snooping; firewall prompts and whether the TCP prompt covers UDP; `setMulticastInterface` with several adapters; `reuseAddr` and `reusePort` semantics per OS (Node `engines` is `>=24`, `package.json:26`; the `reusePort` option name from the Node docs, not checked).
- Whether the user's machines resolve `<name>.local` natively.
- Whether the group `239.255.47.21` or UDP 47921 collides with other software on his LAN.
- Clock skew in practice (window +-1 minute).
- Nothing was run: spec and greps only.

## 13. Open questions

| # | Question | Recommendation |
|---|---|---|
| 1 | Default: OFF until `machine discovery enable`, or ON? ON means every machine of a hostile LAN (hotel, office) sees an IP and a TCP port of a machine daemon, answers any scan, and parses UDP there; OFF means a joiner finds nothing until the introducer enabled it (`admin invite` says so); the product cannot know whether a network is trusted | OFF; `setup`, `join`, `admin invite` and `status` print one line offering `machine discovery enable`; per-network control through `--on` and `disable` |
| 2 | Accept T-151: any LAN host can answer a scan and attract a joiner who does not compare the address (offline PIN test from one proof, T-86 extended)? Irreversible to the extent that users get used to it | Yes in D-3: addresses only, never auto-picked, the user compares with the invite address; if refused, `join --via` stays typed and use B is not built |
| 3 | Confirm the hard rule 1 amendment of section 8 (a UDP socket while discovery is enabled, and the 16-byte answer to the unauthenticated scan) | Yes; without it nothing here ships |

Decided here, not asked: custom protocol over mDNS; IPv4 first; hints in `discovered.json`; no firewall automation; `discovery` group (the `peer` group is unchanged); scan answered by every enabled daemon with address and port only, never by window state; constants as in section 4.
