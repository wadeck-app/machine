# Peer relay address: daemon command for the Networks page (MACH-202)

**Status:** v0.1, 2026-12-24. Spec only, no code. Tags: [V file:line] read in code, [I] inference, [?] not verified.
Related: `relay-api.md`, `lan-discovery.md`, `relay-free.md` section 4, decision 198 (`_index.md:207`), threat T-33, T-149, T-30.

## 1. The gap

The Networks page says "not on this network (pinned in: home)" only for a machine that is pinned elsewhere, has no pin in the active network AND is not `direct` [V `networksFlow.ts:139-152`]. A machine pinned nowhere is never classified (`continue`, [V `networksFlow.ts:147`]), and the page has no address to show for it. The page sees pins (it reads the connections files, [V `networks.ts:69-83`]) and the daemon `reachability` answer, which carries state and text, never an address [V `reachabilityProbe.ts:60-61`, `reachabilityWiring.ts:36-38`, `networksRoute.ts:32-52`]. The relay record and the LAN hints are visible only to CLI code (`machine list --json` field `relay`, [V `listPresence.ts:15-28`]).

## 2. What exists (grounding)

| Fact | Where |
|---|---|
| Address order of a dial: `--address`, else pins of the ACTIVE network (relay NOT asked), else relay record, else remembered record, else LAN hint only | [V `peerConnect.ts:74-112`] |
| LAN hints are prepended to pins and relay addresses: fresh 10 min, at most 2 tried, 4 kept per peer, never written to `peer-records.json`, re-checked on read | [V `peerConnect.ts:56-69`, `discoveryStore.ts:13-14,56-78`] |
| A relay record is used only after `verifyAddressRecord` against the admin-signed registration (identity key, seq not going back, under 30 days) | [V `peerAddresses.ts:148-154`, `addressRecord.ts:17`] |
| Destination rules refuse loopback, unspecified, link-local, metadata hosts, per address with a reason | [V `addressRecord.ts:113`, `peerAddresses.ts:136-145`] |
| At most 8 addresses per record | [V `addressRecord.ts:12`] |
| The highest verified record per peer is remembered in `<configDir>/peer-records.json` (public data) | [V `peerAddresses.ts:12,60,92`] |
| One `getMachines()` request returns every machine (record, `online`, `lastSeen`); `lookupPeerPresence` verifies each and commits them in one locked write | [V `peerAddresses.ts:226-254`, `relayClient.ts:253`] |
| `online` / `lastSeen` are the relay's claim, "can lag or lie" | [V `peerAddresses.ts:169`] |
| The daemon probe dials every trusted peer every 30 s while someone asked in the last 5 min, from memory, never waits | [V `reachabilityProbe.ts:11-20,164-186`] |
| The probe dials through `resolvePeerTarget` with `pinned` from the active network: a PINNED peer never makes the daemon fetch its relay record | [V `noticeWiring.ts:42`, `peerConnect.ts:81-83`] |
| The record is network-independent: the relay knows no network name; a named network is a local connections file (decision 198) | [V `connectionNetworks.ts:1-3`, `_index.md:207`; `addressRecord.ts` has no network field] |
| Daemon commands: loopback `127.0.0.1`, `POST /<command>`, bearer token from `health_token`; an older daemon answers "Unknown command" | [V `daemonClient.ts:75-85,104-110`, `postUpdate.ts:37`] |
| Same shape of command already exists | `reachability`: [V `commands.ts:319-324`]; in-process form when no daemon runs |

## 3. Decisions (technical)

| # | Decision | Why |
|---|---|---|
| D1 | New read-only daemon command `peer-addresses`, no `network` parameter. [?] exact name-to-method mapping of the daemon dispatcher (not read; `reachability` is the model) | The record has no network; a `network` parameter would be a fake filter. "For a network" is answered by the page: it holds the pins of each network and combines them with these facts |
| D2 | Facts only, no verdict and no wording. The sentence stays in `networksFlow.ts` (tested there) | One place for words (as `reachability.ts` does) |
| D3 | Per peer the answer reuses `PeerRelayInfo` (`listPresence.ts:15-28`), plus `hints` and a per-address `onLocalSubnet` | `machine list --json` and the page share one shape |
| D4 | Source of the relay part: one `getMachines()` through `lookupPeerPresence` when the daemon's last fetch is older than 60 s (single-flight, cached in memory); else the cache. Relay down: remembered records, `source: 'last-known'` and a `problem`, never an empty success | The probe never fetches the record of a pinned peer (section 2), so the remembered file would be stale exactly for those peers [I]. P-2: the source is always named |
| D5 | "Read-only" means: no trust, policy, audit or peer effect. The only write is the `peer-records.json` cache that `machine list` already writes (verified records only) | Reusing the verified path avoids a second verifier |
| D6 | No relay configured: remembered records only, `noRelay: true` (as `listPresence.ts:57-67`). Not initialized: `{ initialized: false }` like `reachability` | Same contract |
| D7 | `onLocalSubnet`: `true` / `false` for an IPv4 literal against the non-loopback IPv4 interfaces of this machine; `null` for a name or IPv6 (says nothing about a subnet, same rule as wake, [V `wake.ts:207-218`]). Pure function in `machine-core`, interfaces injected; [?] whether the subnet helpers of `wake.ts:154+` or `discovery.ts:182-204` (`onLink`, not exported) can be shared | Keeps core free of I/O (CLAUDE.md) |
| D8 | Hints come from `readDiscovered` (re-checked, 10 min) and are returned apart from the record, with `seenAt`. Never merged | A hint is unsigned (T-149); mixing would hide its weaker proof |
| D9 | Addresses are never logged, audited or put in an error text. Strings go through `printable`; refused addresses are listed as `reason` text only | Section 5 |
| D10 | The module route is a thin pass-through added to `GET /networks` (field `addresses` next to `reachability`), with the same best-effort note when the daemon is down or old ("Unknown command" gives the `machine cli update` note, as `networksRoute.ts:48-50`) | The page already calls this route once |
| D11 | The page may only state what the facts prove (section 4); a doubtful case keeps today's text | Overlapping subnets (section 4) |

## 4. Wire (daemon answer)

```
{ initialized: true,
  relay: { configured: boolean, fetchedAt?: number /* epoch s of the getMachines */, problem?: string },
  peers: [{ uuid, name,
    record: PeerRelayInfo & { addresses: Array<{ host, port, onLocalSubnet: boolean | null }> },
    hints:  Array<{ host, port, seenAt, onLocalSubnet: boolean | null }> }] }
```

Only trusted peers of the local directory (same set as `reachability`); the peer count is capped at `PROBE_MAX_PEERS` (64, [V `reachabilityProbe.ts:22`]). A peer with no record: `record.source: 'none'` and `problem` (text of `NO_RECORD_PROBLEM`). Payload: none. Answer size: 64 x (8 + 4) addresses, small.

What the page can conclude, new cases only (existing rules unchanged):

| Facts | Statement allowed |
|---|---|
| Not direct, all IPv4 record addresses and fresh hints `onLocalSubnet: false`, at least one private-range literal | "Its last published address (X, published N ago) is not on a network of this machine: it is probably on another network" (hedged, [I]) |
| Not direct, an address `onLocalSubnet: true` | Nothing new: "not reachable directly" (the machine may be off, or on another LAN with the same numbers) |
| Only public, IPv6 or name addresses | Nothing new (cannot tell) |
| `online: false`, `lastSeen` | May be shown as "the relay says offline since T" (relay claim) |

Limit [I]: two LANs both numbered 192.168.1.0/24 (common) make `onLocalSubnet: true` for a machine that is elsewhere; the page then keeps today's text. A VPN, or a peer behind NAT with a public address, gives no evidence. The pinned-elsewhere rule stays the main detector.

## 5. Threat model

- Hint only. The address never decides who answers: TLS 1.3 pin and pair proof do (T-33, T-149). The command opens no connection and sends nothing to a peer. The relay request is the one `machine list` already makes (metadata the relay sees: that this machine asked, T-30).
- Hostile relay: it can replay an old valid record (T-33 limit 1) or lie on `online`: the page words it "published", "the relay says", never "is". A forged record fails verification and is a `problem`, not an address.
- Privacy: addresses (often home public IPs and LAN numbers) cross only `127.0.0.1` with the bearer token; any process of the same user holds that token and already reads `peer-records.json` and `discovered.json` (0600), so no right is widened (A-3 [?] not re-read). The module route answers the page of the same user; no other listener, no audit line, no log of values (D9). Screenshots of the page expose them: product question Q1.
- No new right, no widening (hard rule 4 untouched). A new threat-model row (delta of T-33: "addresses shown by the page") is added with the build, not now.

## 6. Tests (write first, P-7)

Core (pure): `onLocalSubnet` for IPv4 in / out of subnet, /31 and /32, network and broadcast addresses, name, IPv6, loopback-only interfaces, empty interface list (`null`/`false` stated explicitly).
CLI command, in-process with `fakeRelay.ts`: record verified and returned; forged / rolled-back record becomes `problem` not an address; refused destination listed as reason; relay down gives `last-known` with `problem`; no relay gives `noRelay`; peer with no record; stale cache refetched after 60 s, not before (injected clock); two parallel asks make one `getMachines`; pinned peer still gets its record; hints returned apart, expired hint dropped; not initialized; a revoked peer absent; one test asserting no address appears in the audit log or in a thrown message.
Real daemon: command answered over the loopback with the token; old-daemon "Unknown command" path in the module.
Module: `routeContracts.test.ts` entry for the new field; `networksRoutes.test.ts` daemon down / old / initialized false.
Page flow (`networksFlow.test.ts`): each row of the table in section 4, including the overlapping-subnet case keeping today's text.
Layout: run `npm run check:layout` before shipping any new table text (CLAUDE.md); needs the dev server, not part of `npm test`.

## 7. Work packages (order)

| WP | Content | Package |
|---|---|---|
| 1 | `onLocalSubnet` + tests | machine-core |
| 2 | `peer-addresses` command, 60 s single-flight cache, `parityMap.ts` entry [?] parity test requirement | machine-cli (files owned by another agent today: coordinate before touching) |
| 3 | Module route field, contract, notes | app-module-machine |
| 4 | Flow rules, wording, empty states | dsl-lib-machine, page |
| 5 | Threat-model delta, `_index.md` decision, `machine list --json` `onLocalSubnet` (Q4) | specs |

Not part of this spec: auto-detecting the network (decision 198 chose manual), writing pins, any wake.

## 8. Product questions (recommendation each)

| # | Question | Recommendation |
|---|---|---|
| Q1 | Show the raw address on the page? | Yes, on the Networks page only, in the detail line: pins are already shown there |
| Q2 | Wording when only the address evidence exists: "not on this network" is a named-network claim the facts cannot make | "probably on another network (its last address X is not on a network of this machine)" |
| Q3 | Does opening the page trigger a relay request (60 s cap), or only a Refresh button? | Automatic with the cap: the daemon contacts the relay anyway; a button adds a step for a read |
| Q4 | Add `onLocalSubnet` to `machine list --json` and the list line too? | Yes later (WP5), same facts for CLI and page (app-module-parity) |
| Q5 | Accept the same-numbered-LAN blind spot, or ask the user to name each network's subnet? | Accept: naming subnets is auto-detection by another door, which decision 198 postponed |

## 9. Not verified

Daemon dispatcher name mapping and payload handling; `parityMap.ts` rules for a new command; reuse of the subnet helpers; whether `peer-records.json` has a restrictive file mode; `getMachines()` rate limits on the real relay and its cost with many machines; the A-3 wording; behaviour on a real second LAN; no test or build was run.
