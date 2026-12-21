# Relay-free operation: any trusted machine plays the relay

**Status:** 2026-12-11: the introduction secret is a 4-digit PIN, not an 80-bit key (decision 179, section 3.5, T-86 rewritten); every "key" of the introduction below that still says 80 bits, 4 groups or 20 failures is the superseded design. R-A and R-B BUILT 2026-12-09, and every admin command that sends a document works with no admin relay token (section 10, last bullets) (delivery, presence and page routes: section 10) (core `introduction.ts`, transport `onUnknownPeer`/`connectAsGuest`, daemon `introductionService.ts`, CLI `admin invite`, `join --via`, `admin approve` source, `setup` with no relay; tested on loopback, never run on two real machines or a real relay). Deviations from this text are listed in section 10. Earlier: SPEC ONLY. Rewritten 2026-12-06 after the user's challenge: "what the relay does, could any machine in the network not do it?". Answer: yes, except for ONE thing (section 2). The previous design (two dial directions R and W, binary frames, courier, announcer, LAN discovery) is superseded; its decisions are marked in `_index.md`, not renumbered.
Decisions 144 to 149 and 152 (revised), 150 and 151 (superseded); threat rows T-85, T-86, T-89, T-92 (revised), T-87, T-88, T-90, T-91 (superseded). Builds on: peer-fallback.md Part 1 (carriers, #199, adopted), relay-api.md, threat-model.md hard rules 1, 4, 5, 6, 8, 11.

## 1. The relay's roles and who can play them

| # | Role of the relay (source) | Can a trusted peer play it? | Stranger needed |
|---|---|---|---|
| 1 | Token gate: pairing code or device login confirmed by a human in the relay console, scope `machine`, 5 starts per 10 min per address (relay-api.md "Pairing claim", "Device login") | Yes, replaced by one single-use introduction PIN (4 digits) shown on the trusted machine and typed on the new one | YES |
| 2 | Candidacy store: `POST`/`GET` candidacy, 15 min in memory, 4 pending per token, 32 total, `observedIp` (relay-api.md "Candidacy") | Yes: the daemon keeps it in memory; the admin CLI reads it over the local API | YES (the poster is not yet trusted) |
| 3 | Decision and approval mailbox: `PUT .../decision`, sealed approval at most 16 KiB, kept 5 min | Yes: the same session returns it | YES (same session) |
| 4 | Ownership binding of a uuid to a token, `too_many_machines` | Not needed: a registration is admin-signed (hard rule 4); this is relay access control | no |
| 5 | Address directory: `PUT`/`GET` signed records, highest `seq` wins | Yes: any replica serves a record signed by its subject (Part 1 "Address hints", verified as for the relay, T-33) | no |
| 6 | Presence: heartbeat, `online` under 120 s | Not replicated: derived by dialing (`ping`); the `online` column is lost without a relay | no |
| 7 | Document inbox: 256 documents, 64 KiB, 30 days, sealed | Yes: Part 1 carriers (replicas) | no (the addressee is enrolled) |
| 8 | Admin token (`machine-admin` scope, `admin login`) | Not needed: network authority is the admin key and its passphrase, the token only authorizes relay calls | no |
| 9 | Stable public address (rendezvous) | Only when the peer is reachable from the new machine, same condition as any peer connection. Across NAT with no overlay or port forward the relay stays the only rendezvous (connectivity.md S2b, S5, S6) | no |

## 2. The one thing a peer lacks

An entry point a STRANGER may knock on. Every peer connection today needs a pinned key and a pair secret; a new machine has neither. Roles 1 to 3 all reduce to that. Everything else exists (Part 1) or is not needed.

## 3. Design: one mode, the new machine dials any trusted machine

The address of the trusted machine is typed once on the new machine, like the relay URL today. The trusted machine plays the relay's candidacy role with the same candidacy shape; the human proof is the introduction key typed on the new machine instead of the relay-console login code.

### 3.1 Flow

1. Trusted machine T (holds the encrypted `admin.key.json`; every enrolled machine does, decision 176, `admin-key-distribution.md`): `machine admin invite [--minutes n]` opens the window and prints the introduction PIN (4 decimal digits from a CSPRNG, uniform, leading zeros kept; valid 15 minutes at most, decision 179) and its addresses.
   Output (2026-12-21, UX; exact text in `adminScreens.test.ts`): title `Introduction window open for 15 minutes`, then `PIN` and `Fingerprint` on their own indented lines (the whole block on stderr: the PIN never reaches stdout, a log or a file), then `On the new machine, run:` and the command alone on a line (first address only; all of them stay in `--json`), `Type the PIN there only if the fingerprint it shows is identical.`, then `Waiting for the new machine...   (Ctrl-C closes the window)` (`--no-wait`: `Then, here:  machine admin approve`). A `[warn]` block comes first when there is no usable address or a discovery note. The safety rules (single use, void after 3 wrong tries) are NOT repeated at each run: they live in `machine admin invite --help` and here.
2. New machine N: `machine join --via <host:port>` (or the scan of `lan-discovery.md`). N first connects and reads the key T really presents (decision #396): it prints the FULL fingerprint of that key and sends NOTHING; the connection stays open (T waits 5 minutes at most, or the rest of the window). The human compares it with the one `machine admin invite` printed and types the PIN only if they are identical; typing the PIN is the validation. The PIN is read at a visible prompt `PIN (4 digits): ` (decision 189; never a flag or an environment variable), validated as 4 digits, and the proof then goes on the SAME TLS session. A wrong PIN does not end the command: the host closes that connection, the joiner prints `Wrong PIN (attempt n of 3). Check the PIN shown on the other machine.`, reconnects to the SAME key (another key aborts) and asks again; after the 3rd it says to run `machine admin invite` again.
3. Channel: TLS 1.3 as today. The daemon of T, finding an unregistered client key during an open window, treats it as the GUEST: pair secret = `HKDF-SHA256(PIN, "machine/introduction/v2")` (32 bytes), then the existing pair proof (`exchangeProofs`, `proofFor`, `channel.ts`, HMAC over the TLS exporter) runs unchanged on both sides. T reads the 33-byte client proof FIRST and answers only after it verified (a guest variant of the order today, so nothing is written to a stranger). N thereby also knows it reached the machine that shows the key.
4. N sends one `candidacy` frame (4 KiB: `name`, `hostname`, `identityPublicKey` equal to the TLS key, `random`, `uuid`; validated by `reviewCandidacy` as the relay's POST). T answers with `candidacy-result` frames pushed on the same session: `pending`, then `approved { approval }` (at most 16 KiB) or `rejected`. Reconnecting with the same key resumes.
5. In the foreground (#398) `machine admin invite` shows the candidate and approves it right there with the code of `machine admin approve`. Screen, in order: `New machine   <name>   (<address>)`, `Fingerprint   <full>` alone on its line, `It must read the same on "<name>".` (M1), `[warn]` blocks only when they change the decision (uuid bound to another token, candidate chose a local allow list, uuid trusted with another key, revoked earlier), then the prompt `Admin passphrase (Enter alone cancels):`. There is NO y/N question: typing the passphrase is the confirmation (same as the page). After a correct passphrase: `Approved: "<name>"` and the delivery report; NO security code on this path (decision 188; the relay path prints `Security code   <code>` and `It must read the same on "<name>". If not, run:   machine admin revoke <name>`). An empty answer or Ctrl-C prints `not approved: ... Nothing was signed or sent`; a wrong passphrase fails when the key is decrypted (no retry, nothing sent). No terminal, a time-out or an error is printed with its fix, asks once per candidate and leaves the window open. `machine admin approve` stays for `--no-wait`, those cases and the relay; it lists the introduction next to relay candidacies (source "introduction from <address>"), shows the same screen, signs and seals the approval exactly as today (`sealApproval`, decision 78) and hands it to the daemon over the local API; the daemon forwards it to the waiting session.
6. N verifies (`checkApproval`) and pins the admin key (`applyApproval`) with no security code and no question (decision 188: the PIN proof and the two fingerprints already authenticated both machines). The window closes at the first decision.

| Relay call | On the trusted machine |
|---|---|
| `POST` candidacy | `candidacy` frame, same fields and checks, one slot |
| `GET` candidacy | `candidacy-result` pushed on the session |
| `GET` candidacies (admin) | local API list; `observedIp` = remote address of the session (`PeerSession` exposes none today) |
| `PUT` decision | local API decision, the daemon forwards the sealed approval |
| token, pairing, device login | the introduction PIN |

A guest session accepts nothing but `candidacy`; every other frame is the existing fixed `unknown-message`. Old builds refuse the key path loudly.

### 3.2 Minimal security measures (all of them)

| Measure | Value |
|---|---|
| Window | Opened only by a human on T (`admin invite` over the local API token, hard rule 2 intact); memory only, so a daemon restart closes it; default and maximum 15 minutes (`--minutes` only shortens it); closed at the first decision, `Ctrl-C`, timeout or the 3rd wrong proof |
| Pre-handshake bound | Unknown key: read exactly 33 bytes (`PROOF_BYTES`) within 5 minutes at most (decision #396: the joiner shows the key it read and a human compares it before typing the PIN; never more than the remaining window), no JSON, no allocation proportional to input; one byte more or a late proof destroys the connection; nothing written before the proof verified |
| One slot | One candidate key per window; it holds the slot only after its proof verified (an unauthenticated flood cannot occupy it); the same key may reconnect |
| Failure cap | the 3rd failed proof in total (any address; a late, oversized or early-closed proof counts too) closes the window for good and audits it; the host log says so without the PIN; the guest only sees the connection close (nothing is written to a stranger) and its error names the fix: open a new window with `machine admin invite`. The per-address block of the first design is gone (3 per address equals 3 in total) |
| Closed | The unknown-key branch is byte-identical to today (`channel.ts:339-340`: reject with the logged reason); tested |
| Audit, hard rule 8 | `introduction-opened`, `introduction-connected` (address), `introduction-scanned` (address of a LAN scan the discovery answered), `introduction-failed` (address, reason code, `cause` class, attempt), `introduction-refused` (address, `reason`: slot-taken, closed, too-many-guests, too-many-guests-per-address, window-closed, already-registered; `peerId` for the last), `introduction-accepted` (key id, name, hostname, address), `introduction-closed`; at most 20 connected, 20 scanned and 20 refused lines per window; never a PIN, a MAC or a passphrase |

Not kept from the earlier design: a second dial direction, new binary frames, a courier, an announcer, LAN discovery, observed-IP hints (Part 1 owns the hints), per-direction listeners.

### 3.3 Hard rule amended: rule 1 (unauthenticated frame)

Current text: "The peer listener answers nothing before a valid first handshake message, parses nothing else pre-authentication, and is never reached by the local API."

Amendment, appended to rule 1: "Exception (decision 145): only while a human-opened introduction window is open (memory only, at most 15 minutes), the listener also accepts ONE client key that is not registered, reads exactly one 33-byte proof frame from it, answers only after that proof verified against the single-use introduction key, and then speaks only the `candidacy` frames to it. Closed, the listener behaves byte for byte as before."

Reversible: the whole mode is one optional callback `onUnknownPeer` in `listenForPeers`; removing it restores the current rule. Rules 4, 5, 6, 8, 11 unchanged: the key authenticates a channel and creates no right; registration, pair secrets and policy still need the admin signature; the approval stays sealed to the candidate. Confirmed by the owner 2026-12-11 (hard rule 10); applied in threat-model.md.

Why a MAC and no PAKE: the proof is HMAC over the TLS exporter keyed by the PIN-derived secret, no new crypto (decision 47). A MITM that terminates TLS gets a proof over ITS OWN session and can test all 10,000 PINs offline from that one proof. A PAKE would stop it; the owner accepted the residual on 2026-12-11 instead of a hand-built or new-dependency PAKE (decision 179, T-86).

### 3.5 The PIN (decision 179, owner 2026-12-11)

- Format: 4 decimal digits, rejection-sampled from 16-bit CSPRNG draws (no modulo bias), leading zeros kept; `machine admin invite` shows it once on stderr; `--json` and the audit carry none.
- Life: 15 minutes at most (the default; `--minutes` only shortens), single use (one slot, closes at the first decision), void after 3 wrong proofs.
- Typed at a VISIBLE prompt on the new machine (`join --via` or the LAN join; decision 189: a temporary code, single use, 15 minutes, 3 tries, not a password), AFTER the fingerprint of the key really presented was shown and compared (decision #396, `lan-discovery.md` 6.1); a malformed text (not 4 digits) is refused before any proof is sent, without repeating it. The prompt waits 5 minutes at most (the time T keeps an idle connection), then fails loudly with the fix. No terminal: refused loudly (no PIN source).
- Order unchanged: PIN, then the candidate with its security code, then the admin signature on `machine admin approve`. The PIN creates no right.
- Mitigations of the residual (T-86): the fingerprint comparison before the PIN (closes the offline test by a host that is not the introducer, when the user compares), no stretch (D-drop-scrypt: an offline test then needs the user to ignore a mismatch), 3 failures, 15 minutes, single use, the security code compared on the new machine, the admin signature after.

### 3.4 Who signs, the security code

- Only a human unlocking the admin key signs (P-5, hard rule 4). T is the introducer AND the approver: it must hold `admin.key.json`. Without it `admin invite` stops before opening the window, naming the fix (run it on a machine that holds the admin key). No courier.
- The security code is NOT compared on this path (decision 188, 2026-12-21): the PIN proof, the two fingerprints and the TLS session authenticate both machines. It stays on the relay path (T-05).
- After approval N shares a pair secret with T only. Every other machine learns N through `peer` documents: direct delivery when online, else Part 1 carriers; until then it cannot connect to N (peer-fallback.md S-1).

## 4. Addresses

- Order stays: `--address`, pinned addresses, the signed record with the highest seq. New: when there is no relay or it fails, `peerConnect` falls back to REMEMBERED records (`peer-records.json`) with one `[warn]` and the source tag; today `run` throws (`peerAddresses.ts:160-168`).
- Records between peers are Part 1 "Address hints" (signed by the subject, verified against the receiver's own registration, rollback refused, unknown subject ignored). The store keeps the VERBATIM signed record (decisions 131-132). The frame belongs to Part 1 (#199); no separate `address-put` here.
- Names: a stable DNS or `.local` name is already a valid host (`hostProblem`); nothing to build.
- LAN discovery (reopened by the user 2026-12-20, PROPOSED): [lan-discovery.md](lan-discovery.md), decision 185. Addresses of other peers and the introducer on the same LAN, no typed IP; hints only.
- All machines changed address at once: the signed addresses are dead; type one address (`--address`) per machine not yet connected, then the records spread. The relay, if configured, also answers.

## 5. What changes for the user

| Before (relay) | After (relay-free, the relay path stays) |
|---|---|
| `machine setup relay.example.com` (relay mandatory) | `machine setup` (no relay: identity, admin key, first machine) |
| New machine: `machine join relay.example.com`, login confirmed in the relay console | `machine join --via 192.168.1.20:47921`, then the 4-digit PIN typed at the prompt |
| Admin: `machine admin login` once, then `machine admin approve` | Trusted machine: `machine admin invite` (prints address and PIN), then `machine admin approve` |
| Candidacy lives on the relay 15 min | Candidacy lives in the daemon of T during the window |
| Security code compared on N | Same |
| `machine run` fails without relay or with relay down | Remembered address, one `[warn]` |
| `machine list` presence from the relay | Presence by dialing; `online` absent without a relay |
| `machine admin allow` to a sleeping machine: relay inbox | Direct, else Part 1 carrier, else relay inbox if configured |
| Address changes published to the relay | Same, plus carried between peers (Part 1) |
| Relay unreachable: enrollment impossible | Needs only T reachable from N (NAT limit: section 1 row 9) |

## 6. Threats

Active rows in threat-model.md: T-85 (stranger entry), T-86 (key guessing), T-89 (address poisoning), T-92 (revocation reach without a relay). T-87, T-88, T-90, T-91 are superseded (merged into T-85, dropped with the courier, owned by Part 1).

## 7. Phasing, TDD, parity

| Release | Content |
|---|---|
| R-A | Remembered-address fallback, relay optional for `run`/`ping`/`list`, T-20 (a) wording fixed to what the code does |
| R-B | Core: PIN, derivation, candidacy frames, caps (pure). Daemon: window, `onUnknownPeer`, candidacy store, local API. CLI: `admin invite`, `join --via`, `approve` source; `setup` and `join` without a relay. Rule 1 amendment of 3.3 confirmed by the owner 2026-12-11 |
| Part 1 (#199) | Carriers and address hints; not a prerequisite for R-A or R-B |

TDD (P-7), minimum: (1) core: PIN format (4 digits, uniform, leading zeros), derivation vectors; wrong PIN, other session, replayed proof refused; (2) transport: closed window byte-identical to today; open window: 33-byte bound, 3 s, one slot, same key reconnects, other key refused, 3rd wrong proof closes and the right PIN is then refused, expiry, single use; nothing written before the proof; (3) MITM relaying the proof fails; (4) CLI end to end with a relay double that throws on any call: invite, join, approve, code equal, pin; hostile T swaps the admin key (code differs, nothing pinned); (5) no PIN in any log, error, audit line or JSON answer (word-boundary grep test: 4 digits occur by chance in a port or a date); (6) T without admin key stops before opening; (7) `peerConnect` with no relay, with a failing relay, with neither; (8) `npm run test:relay` unchanged.

Parity (app-module-parity.md): P1.12 read-only window state and the source "introduction" in the Candidacies table; P2.10 open and close the window from the page (PIN shown once). `join` and `setup` stay CLI only.

## 8. UNVERIFIED (read before building)

- Whether `admin.key.json` exists on a joined machine: it does NOT today (only `admin init` writes it, `admin.ts:78-102`); decision 176 makes it exist, how: `admin-key-distribution.md`. R-B needs its work packages 1 and 2 first.
- Whether the first machine can register itself with no relay using the code behind `admin register`.
- `PeerSession` remote address; `listenForPeers` guest order (read first, write after) against `ByteStream`, `channel.ts:79-136`.
- The exact local API command names.

## 9. Open questions (irreversible only; not decided)

| # | Question | Why it cannot be undone | Options |
|---|---|---|---|
| OQ-1 | DECIDED 2026-12-06 by the user (decision 176): option B, every machine holds the encrypted admin key and may introduce. Was: which machines may run `machine admin invite`: only those that hold the admin key today (the machine that ran `init`/`setup`), or every machine, which requires copying the encrypted admin key to each joined machine at enrollment (decision 23 says every machine, the code and README.md:419 say only the admin machine) | A copy of the encrypted admin key cannot be taken back, and each copy is one more target for offline passphrase guessing (AR-7) | A: keep it as coded; the new machine dials the admin machine (or any machine that already holds the key). B: copy the key at enrollment (sealed in the approval) so every machine can introduce; "any machine" then holds fully |

The amendment of hard rule 1 (3.3) is reversible and is not an open question: confirmed by the owner 2026-12-11.

## 10. Built 2026-12-09: deviations and limits

- R-A: `resolvePeerTarget` falls back to the last verified record of `peer-records.json` when no relay is configured or the relay is unreachable or has no record (one `[warn]`, source `remembered`); a record the relay gave and that does not verify is refused, never replaced by the memory. `machine list` with no relay shows the remembered addresses ("presence unknown"). T-20 (a) reworded in threat-model.md.
- Hard rule 1 amendment (3.3) applied in threat-model.md on the owner's instruction of 2026-12-09; confirmed by the owner 2026-12-11.
- Every enrolled machine that holds the encrypted admin key can run `admin invite` and `approve` (tested with a machine that never ran `init`: decisions 176, 177). A machine without the file stops before opening, naming the fix.
- The PIN is printed on STDERR (never stdout, a log or a file), like a generated passphrase; `--json` carries no PIN. Built 2026-12-11 (decision 179): the daemon answer field is `pin` (was `key`), HKDF domain `machine/introduction/v2`, default 15 minutes, 3 failures in total, `--minutes` above 15 refused. `admin invite` stays in the foreground until the window ends (`--no-wait` returns, `--close` closes).
- `join --via` takes an address only (`host:port`): a new machine knows no peer name. No `--resume`: the window closes at the decision and keeps nothing; a join that is not confirmed starts over with a new PIN. After a join the typed address is pinned in `connections.json` for the introducer.
- A decision is refused (`not-connected`, window kept open) when the candidate's session is gone; the same key reconnecting resumes the same candidacy.
- Audit lines: `introduction-opened`, `introduction-connected`, `introduction-scanned`, `introduction-refused` (address, reason: slot-taken, closed, too-many-guests, too-many-guests-per-address, window-closed, already-registered), `introduction-failed` (address, reason code: bad-proof, late, oversize, closed-early, candidacy-refused; `cause`: wrong-pin, old-introduction-version, timeout, malformed, connection-closed; `attempt`), `introduction-accepted`, `introduction-closed`.
- Host live lines: `machine admin invite` (foreground) prints one timestamped line per window event read from the daemon status (`events` since a cursor, 100 kept in memory): a scan answered, a connection with its address, a wrong PIN with its attempt, another failed proof with its cause, the PIN accepted with the name; the end of the window keeps its own closing line.
- Joiner log: `machine join` and `join --via` append one timestamped line per step to `<configDir>/join.log` (scan result, address chosen, connect ok or failed with its kind, fingerprint presented, PIN length and parse result, proof sent, host answer, channel closed, Ctrl-C); never a PIN, key or passphrase; 256 KiB at most (oldest lines dropped); every failure message ends with `Details: <path>`; `machine join --log` prints the last 40 lines.
- A slot held by a verified guest that disconnects before a decision is freed at once (Ctrl-C then retry, even with a new key).
- `setup` with no relay named, stored or logged in creates identity and admin key only (admin allow list by default), says it is relay-free and what to run next. The first machine does not register itself (its own registration is created when it approves another machine).
- Limits that remain (spec table): role 6, presence (`online` absent; `list` says "presence unknown", `ping` dials); role 9, rendezvous across NAT (`join --via` names the cause: both machines on one network, a VPN or a port forward, or a relay).
- Delivery after `admin approve` from an introduction (built 2026-12-09): the documents of the NEW machine (peer documents, notice recipients, aliases) ride the introduction session as `introduction-document` frames (the daemon waits for `introduction-document-ack`, 5 s each, then `introduction-end`); the new machine keeps them in memory and applies them with the shared applier only AFTER the code was confirmed and the admin key pinned (it says so: "installed (kinds)"). The approved session outlives the 5 s linger (60 s, or until `finish`). The report says "Handed over to <name> on its introduction connection". The other peers get direct delivery (`deliver-document` with ack). Policies are not part of an approval (as with a relay).
- Exit code with no relay: a machine that cannot be dialled is OFFLINE, not a failure: `admin approve` exits 0, names each offline machine with the kinds it misses and the cause, and gives `machine admin distribute <uuid>` to run when it is online. A machine that answered and refused a document is still a failure (exit 1). Never applies when a relay is configured.
- Presence (role 6): `machine list` with no relay (or a relay that said nothing) shows `presence: online|offline (dialled, ..., checked N s ago)` from the reachability probe of the daemon (4 s limit, 4 at a time, refreshed every 30 s while asked). The age is the age of the probe, so a machine that just stopped can still read online for up to 30 s. No history: "last seen" is the last direct contact the daemon recorded. Relay presence stays preferred.
- Page parity: BACKEND ONLY. `POST /introduction` (sensitive + module header, `pin` in the answer once), `POST /introduction/close`, `GET /introduction` (no key). The page entry (P2.10, P1.12) is NOT built: it needs a component that holds a one-time secret and a Close button, a change of dsl-lib-machine (another change set in progress), so `parityMap` says "BACKEND ONLY".
- NOT BUILT / limits: carriers (an offline peer learns only through `admin distribute`) and address hints (a machine added this way does not know the OTHER peers' addresses until `peer connect` or a record). The earlier limit "every other admin command stops with no admin relay token" is LIFTED (next bullets).
- Every admin command with no admin relay token (built 2026-12-09, owner rule "every machine does everything, relay or not"): `adminRelayAccess` never returns undefined. Without `relay-admin.json` it returns a relay-free access (`relayFree: true`, no URL) whose client is `noRelayClient` (an injected test double is ignored there). The signing rules are untouched: same admin key, same passphrase prompts, same y/N questions, same hard rule 4. Only the travel of the documents changes: `put` tries `deliver-document` with an acknowledged installation (decision 86); a machine that cannot be dialled (`unreachable`, `no-answer`) is OFFLINE, named once with its document kinds and the exact retry; a machine that answered and refused (`refused`, `peer-too-old`, `unexpected-answer`), one this machine does not trust (`unknown-peer`), or a run with no peer channel at all, is a FAILURE with its cause. Exit 0 when the signed action stands and every online machine has it; non-zero only on a failure of the action itself or a refusal. With a relay and its admin token nothing changes (direct first, relay inbox as the fallback). The offline line reads "No relay inbox is available (no relay is configured, or this machine has no admin relay token: `machine admin login`)", because a relay may exist without the token.
- Commands covered (CLI): `admin allow`, `allow-set`, `block`, `sign-policy`, `distribute <machine>` and `distribute --policy`, `revoke`, `rename` (another machine and this one), `alias set|rm|send`, `notify-to`, `share-key`; page routes sharing the code: approve (distribution), revoke, rename (both), aliases, notice recipients, delivery retry, allow (see the limits below). `admin forget-relay-record` is the one command that only edits the relay's records: with no relay it stops, says there is nothing to forget and names `machine admin revoke`. `--out <file>` still writes the file, and the delivery is now also attempted (the retry names that file).
- Details that follow from the rule. `share-key`: an offline machine is NOT recorded in the copy ledger (nothing holds the copy, the next send is not refused as a duplicate). `revoke`: removing the record from the relay is skipped; when a relay is joined (`relay.json`) the report warns that the record stays there and names `machine admin login` then `machine admin distribute <uuid>`. Page flows keep an offline machine's documents in the daemon memory for the retry (`deliverItem` counts an offline machine as not stored) and show it as state `offline` (built 2026-12-09, #272, below), not `failed`. `allow` from the page to an offline target answers `ok` with `delivery: 'offline'` (below), not `relay-error`; `relay-error` stays for a target that ANSWERED and refused, or when no direct attempt exists.
- Not run on real machines: only loopback tests (real daemons on 127.0.0.1 for the delivery, doubles for offline and refusal), never two real machines. `allow-set` shares the allow code but its remote set read needs a live peer: not exercised end to end here.
- Rehearsal 2026-12-09: two real daemon processes (bundled `machine.cjs`, isolated config dirs and ports, loopback, no relay), CLI commands in a third process with injected prompts (a passphrase only comes from a terminal): setup, invite, join --via, approve (code equal, notice list installed on the new machine), allow --out + policy install, run (printed the output), ping and list presence online then offline. Not two real machines.
- Page contract, state `offline` (built 2026-12-09, #272; SUPERSEDES the two page limits of the bullet "Details that follow from the rule"). A machine that cannot be dialled (`unreachable`, `no-answer`) with no relay to keep the documents is `offline`: the decision is signed and recorded here, the machine does not have it yet. It is not a failure and not "waiting in a relay inbox". Delivery lists (`deliveryMachines`, `retryDelivery`, every route that returns `machines`): `state: 'offline'`, `code: 'unreachable'`, `reason: 'signed and recorded here, not delivered yet'`, `next: '<machine> cannot be reached. It gets the documents when you press Retry delivery, or run `<retry command>`, while it is online'`, the cause in `cause`. The daemon keeps the documents for Retry delivery (in memory, as for a failure); an offline machine is never "settled". The distribution is not `failed` (exit 0): the dialog is a warning with an Offline Badge on the machine row, the sentence "<machine> is offline: signed and recorded here, not delivered yet" and the fix "Use \"Retry delivery\" while it is online". `POST /allow` (policyWeb `submitPolicy`): `{ ok: true, delivery: 'offline', fallback: { code, cause }, deliveryText: { tone: 'warning', text: 'Signed and recorded here (version N), not delivered yet: <machine> cannot be reached (<cause>). It gets the policy when you run `machine admin distribute --policy <file>` while it is online' } }`; the Allow card shows a warning "Not delivered yet" (never Installed, never Delivery failed). LIMIT: a policy Allow is NOT kept for the page's Retry delivery (only the CLI command `machine admin distribute --policy <file>` delivers it); the Allow result has no Retry delivery button. A target that answered and refused (`refused`, `peer-too-old`), or an unknown peer, stays `failed` / `relay-error`.
- Page parity (built 2026-12-11, #303 and #310; supersedes "Page parity: BACKEND ONLY" above): the "Add a machine" card of the Candidacies page opens and closes the window (PIN in component state only), and approves or rejects the machine that joined. Routes: `GET /introduction/candidates`, `POST /introduction/candidates/:id/approve|reject` (sensitive + module header); `POST /approve-distribute` takes `introductionId` so the daemon hands the new machine's documents over its introduction session. The security code shows after the signature (the new machine knows the admin key only from the approval). Not in the Candidacies table (P1.12 stays a card). Not run against two real machines or in a browser.
