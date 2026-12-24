# Carriers: when does a holder hand over? Contact triggers

**Status:** ANALYSIS (MACH-205, 2026-12-24). Spec only, no code, nothing run. Input to [carriers.md](carriers.md) 3.3, 3.4, Q1 option C and WP-10. User constraint: NO periodic job. Marks: [I] inference from code, [?] not verified.

## 1. What triggers a peer connection today (code, 2026-12-24)

| Trigger | Dials a peer? | Evidence |
|---|---|---|
| Daemon start | No. Starts listener, discovery, inbox loop, notifier, probe object; no peer is dialed | `daemonEntry.ts:217-231,331,374` |
| Resume from sleep | No hook in the daemon [I: no `resume`/power code outside `cli*` and the install script]. The idle-suspend script is a root systemd timer outside the daemon | `idleSuspend.ts:1-3`; grep of `daemonEntry.ts` |
| LAN discovery | Never dials. An announce (at start 0/2/6 s, then every 60 s +-10 s jitter) or a heard announce only records an address hint | `discoveryService.ts:357-358,206,223` |
| Discovery on by default? | Only Windows (Private/Domain networks). macOS and Linux: off until an invite window or `machine discovery enable` | `lan-discovery.md:114-115` |
| Relay inbox loop | Talks to the relay only (heartbeat every 60 s, 5-10 s in special cases), never a peer. Exists only when `relay.json` exists | `inboxLoop.ts:23,517`, `daemonEntry.ts:362-374` |
| Reachability probe | Handshake + close, every 30 s, only for 5 min after a page or CLI asked | `reachabilityProbe.ts:8-12,25-27` |
| Request notices | Dials the recipients when a request is held/ended (event-driven), no hello sent | `noticeWiring.ts:36-47` |
| CLI (`ping`, `run`, `network`) | Dials and sends the revocation `hello` first | `revocationSync.ts:85`, `cliPing.ts:14`, `cliNetwork.ts:57` |
| Admin delivery | Dials at signing and on "Retry delivery" (memory only) | `deliveryRetry.ts:17-18,45` |

Consequence [I]: **no daemon-to-daemon contact exists on its own today.** Every trigger of this spec is new code; "two machines already exchange messages" happens only when a human or an admin action causes it.

## 2. What happens on an incoming connection

| Question | Answer |
|---|---|
| Does the handshake reveal the dialer? | Yes: mutual TLS, key pinned; every message re-checks `directory.lookup(session.peerPublicKey)`, `session.peerId` is the uuid. The holder can look up what it holds for that uuid [I] (`peerService.ts:393`) |
| Does a holder need to be the dialer? | No. Frames run in a bidirectional session after `hello`; the addressee (dialer) sends `carry-have`, the holder answers with its own and the addressee pulls with `carry-want` (carriers.md 3.3 steps 1, 4). A holder-initiated push on a session it did not open is not needed [?: whether `PeerSession` allows an unsolicited server frame is not checked] |
| Is the listener side ready? | Only `carry-put` and `hello` are served (`peerService.ts:434,509`). `carry-have`, `carry-want`, `carry-ack` have no listener code (WP-8, not built) |
| Is hello sent by the daemon? | Only by CLI code (`revocationSync.ts:85`). The daemon's own dials (`noticeWiring.ts:44`) send none; a new carry round must send it first (`peerService.ts:1298`) |

## 3. Options

| | 1. Pure event-driven | 2. Event-driven + "I hold N for you" | 3. 10-minute timer (carriers.md 3.4) |
|---|---|---|---|
| Hand over at | every connection between holder and addressee, announce nothing | same, plus `held: N` in hello/ping | same as today's design, plus timer while something is held |
| Addressee wakes | covered if the addressee dials at start/resume (it asks, holder answers; no announce needed) | same | covered |
| Holder wakes (addressee already up) | covered only if the holder dials at start/resume | same | covered |
| Both up, were unreachable, link restored | **missed** until the next event or human action | **missed** unless a hello crosses; the announce rides a connection that must already exist | covered within 10 min |
| Link appears later / laptop changes network | covered only with a network-change trigger (section 4) | same | covered within 10 min |
| Battery / network | zero idle cost; one round of at most N dials per event, sequential, 3 s timeout each | same + a few bytes per hello | wake-up every 10 min while holding; each wake dials every trusted peer (D-C4) [I] |
| Added by the announce | not applicable | tells the addressee "ask me" when it connected for another reason. In option 1 the addressee asks anyway (`carry-have`, 3.3 step 1), so the announce adds **nothing** for hand-over [I]. It would only save a `carry-have` of at most 128 ids | not applicable |

## 4. Each trigger on its own (addendum: is "any existing message" really needed?)

| Trigger | Scenario lost if removed | Covered by another trigger? | Needed? |
|---|---|---|---|
| (a) Start | A machine was off, comes back (also the update restart of the daemon, `restartGate.ts` [I]): holders in the network are up and it never asks | No: nothing else runs at start (section 1) | **Yes** |
| (b) Wake from sleep | Laptop sleeps with the daemon alive; on wake it is up, the process did not restart, no start event, interfaces often unchanged | Partly: after a long sleep Wi-Fi usually drops and returns, which (c) sees [?: not measured on a real machine]. Not for a short nap on the same network | **Yes**, as "clock gap". Cheap: the 2 s refresh tick of discovery or any existing timer reveals a gap (`discoveryService.ts:356`) [I]; discovery is off by default on macOS and Linux, so the daemon needs one 30 s gap check of its own [?] |
| (c) Network change / link appears | Laptop moves home to office, VPN up, cable plugged, firewall fixed: both machines up, link new, no start, no sleep | No other one (an existing message needs the link to exist already) | **Yes**. Source: change of the interface signature (already computed at `discoveryService.ts:297-300`, only while discovery is active) or the same compare in a small daemon check [?] |
| (c') Heard announce of a peer (LAN) | The OTHER machine's link appears (its VPN, its cable) while mine did not change | Not by (a)(b)(c) of mine. Only on Windows by default (section 1) | Optional bonus: dial when a peer for which something is held is heard after being silent. Zero extra traffic (announces exist, `discoveryService.ts:358`); rate limit per peer (5 min, carriers.md 10) |
| (d) Any existing message holder-addressee | Both up, link already working, document appeared later (signed after a failed direct delivery) | The scenario is real but (d) rarely fires by itself: notices, probes, `run` exist only on human action (section 1) | **Redundant** as a trigger [I]: every case where a message already flows is a case where (a), (b) or (c) of one side already ran, except "no event, a human happens to talk". Keep as a free bonus only if the code path costs nothing: when a session of the addressee is already open and hello is done, a `carry-have` costs one frame |

Residual after (a)(b)(c): both machines up for days, link working all the time, but no round ever succeeded because the document was signed while unreachable and nothing changed afterwards. In that case the admin machine itself already dials at signing and "Retry delivery" (`deliveryRetry.ts`), so the gap is a holder that was NOT the origin [I]. The origin sees `held by` without `applied` and the warning at 24 h (D-C23). Accepted unless the user wants the timer back.

## 5. Recommendation

**Option 1 with triggers (a) start, (b) wake (clock gap), (c) network change. No announce, no timer. (d) is redundant and is dropped as a trigger.**

- Each round: dial every trusted non-revoked peer, recently seen first, sequentially, 3 s each, at most one dial per peer per 5 min (unchanged from carriers.md 3.4/WP-10).
- Hand over happens in the session: the addressee asks (`carry-have`), the holder answers; works when the addressee dialed or the holder dialed.
- Optional (c'): hearing a silent peer on the LAN also counts as (c).
- Announce ("I hold N for you"): not built. Adds nothing over `carry-have` and costs a frame change in hello/ping (old builds, `peerService.ts:1327` answers `unknown-message`).

**The ONE decision for the user.** A document held by a machine that was NOT the signer, with both machines up and linked all the time, is handed over only when something changes (start, wake, network change), not on its own.
- Accept this gap: no timer at all (recommended, your stated rule). The admin sees "held, not applied" and the 24 h warning.
- Or keep a timer that is rare (for example 1 h, only while holding): closes the gap, costs one wake-up an hour.

## 6. Impact on carriers.md work package 10 (scheduler), if recommended

- Remove: the 10-minute periodic round with jitter, and "periodic only with something held" from the tests list; Q1 option C becomes the chosen shape (carriers.md 8 text updated in the same step, Q1 recommendation changes from A+timer to A without timer).
- Keep: round at start, resume and announce, one dial per peer per 5 min, back-off 5 to 60 min, never wakes, off switch, revoked never dialed, `carry-exclude`, Q3 barrier.
- Add: resume detection by clock gap and an interface-signature change trigger, both in the daemon (new, not built; works when discovery is off); tests with a fake clock: gap above the threshold starts a round, a signature change starts a round, neither without a held document.
- WP-9 stays, but the round client must send the `hello` itself (section 2).
- Q3 start barrier is independent: it needs (a) and (b) anyway.

## 7. Not verified

- Real behaviour of Wi-Fi/VPN around sleep (does the interface signature change on resume): not measured.
- Whether `PeerSession` can send a frame the peer did not request; whether the daemon survives sleep with its timers firing late (the 60 s announce and inbox timers fire late after resume: inferred from Node timers, not run).
- That nothing in `daemonUpdates.ts` or `restartGate.ts` dials peers: grep of `setTimeout/setInterval` and `connect` calls only, not every file read.
- Battery cost of any option: no benchmark, no machine run.
- `discoveryService.ts:297-300` as a network-change signal: it recomputes the active interface plan; its exact reaction to a changed address was read, not run.
