# Requests: what peers asked a machine to run

**Version:** v1.0 (2026-11-20). Decisions 73 (local view) and 74 (remote view). Threat model: T-07, T-21, T-39.

A request is a `run` frame that a target refused because the command is not allowed. The target already audits it (`refused`, with the source peer, reason, shell and exact command). Nothing read that log; this adds the readers.

## Local view (decision 73)

| Surface | What |
|---|---|
| Core | `summarizeRequests(lines, { isAllowed, nameOf, pendingLimit, history })` in `machine-core/src/requests.ts`: pure, verifies the chain first |
| CLI | `machine requests` (pending), `machine requests --history [--peer] [--since] [--event] [--limit]`, `--json`; reads `audit.log`, no daemon, read-only |
| Module | Requests page and `GET /api/modules/machine/requests` (daemon command `requests`, same reader) |

- **Pending** = `refused` entries with reason `not-listed` or `no-policy`, grouped by (source peer, shell, command): count, first and last seen. A command that the policy in force lists now (any entry for that peer, even expired or exhausted: renewing is not a new request) is not pending. Newest first, capped (default and maximum 100, `--limit`): T-21.
- **History** = `run` (accepted merged with its `completed` or `failed` by request id: exit code, duration), `refused` (reason), `session` (session-closed, revocation catch-up, ...), `document`. Chronological, last 50 by default (1000 max); filters peer, since, kind.
- **Broken chain**: the verified prefix is trusted; later lines are returned with `verified: false`, never counted as pending, with the first bad line and a count of unreadable lines. The CLI warns on stderr and still lists. An entry without a usable time is counted (`skipped`), not hidden.
- **Logging change**: the `no-policy` refusal now records `shell` and `command` (like `not-listed`, `expired`, `exhausted` already did). Both passed `verifyRequest` (known shell, 1 to 2048 printable ASCII). Output is never logged.
- Everything displayed is printable ASCII and bounded (`printable`): an old or edited log cannot send a control sequence to a terminal or a page.
- **Old refusals (decision 212)**: a refusal whose last report is older than `refusedKeepDays` is not listed and not counted. Setting: `<configDir>/requests-settings.json` `{"v":1,"refusedKeepDays":1}` (1 to 3650, default 1, local and unsigned); an invalid file is an error naming it and the fix. The viewing machine decides, for its own and peers' entries (`refusalAge.ts`). Page: one line "N refusals older than X day(s) hidden" with Show; CLI: `--include-old`. Waiting requests, allow sets and history are never filtered; `machine status` counts the same way.

## Remote view: options (decision 74)

| Option | How | Verdict |
|---|---|---|
| (a) pull over the peer channel | admin machine sends one admin-signed read-only frame, the peer answers from its own log | **Built** |
| (b) push through the relay inbox | each target writes to the admin inbox | Not allowed: machine tokens cannot write another inbox (relay-api.md); it would also make the relay carry command text it never carried (T-25, T-36) |
| (c) local only | run `machine requests` on each machine | What remains for the history, and for the page |

(a) adds one frame pair and no new capability: nothing runs, nothing is written, no right widens (hard rules 3 and 4 untouched). Hard rule 2 holds: the frame is authorized by the admin signature, never by a local token.

### Frames

Request (client to peer), on the authenticated channel, any time after the handshake (no hello needed):

```
{ "type": "requests-list", "request": { "body": B, "signature": "<base64url Ed25519>" } }
B = { v: 1, id: <uuid>, nonce: <16 bytes base64url>, source: <uuid>, target: <uuid>, limit: 1..100, issuedAt, expiresAt }   (exactly these 8 fields)
```

Signed with the ADMIN key, domain `machine/requests-list/v1`. The peer checks, in this order: pinned admin key exists (`no-admin`), well-formed (`malformed`), signature (`bad-signature`), `target` is itself (`wrong-target`), `source` is the machine authenticated on the connection (`source-mismatch`), lifetime at most 60 s (`lifetime-too-long`, default 30 s), clock window with 30 s skew (`not-yet-valid`, `expired`), issued after the daemon started (`predates-start`), nonce unseen (`replay`, the replay cache of `run`), at most 30 per minute per peer (`rate-limited`), audit written (`audit-unavailable`). Each failure is a normal `{ "type": "refused", "id", "reason", "message" }` and an audit entry `refused`.

Answer (peer to client):

```
{ "type": "requests-list", id, machine: { uuid, name }, policyMode: "admin"|"local", now, chain: { ok: true } | { ok: false, line },
  pendingTotal, allowedNow, truncated, pending: [ { peer, peerName?, shell, command, count, firstSeen, lastSeen, reason } ] }
```

| Limit | Value |
|---|---|
| Groups | at most `limit` (1 to 100); newest first |
| Frame | the JSON is at most the frame cap minus 1 KiB (1 MiB cap by default); groups are dropped from the oldest end and `truncated` is set (`pendingTotal` stays true) |
| Command text | at most 2048 printable ASCII characters (already enforced by the policy gate) |
| Rate | 30 per minute per peer (was 6: two open pages or a Retry exceeded it, user 2026-12-05); the first refusal of a minute is audited (`requests-list-rate-limited`) |
| Lifetime | 30 s (max 60 s) plus 30 s skew; single use |
| Audit on the peer | `requests-list` `{ source, id, limit }`, written BEFORE the log is read (no audit, no disclosure); the commands are not copied into it |
| Old peer | answers `refused` `unknown-message`: the client says "update it with `machine cli update`" (`peer-too-old`) |

The client treats the answer as untrusted: strict shape check, caps, every text reduced to bounded printable ASCII, the chain message never sent (only the line).

### What a peer learns

Only the admin (holder of the admin key) can ask, so the exposure is limited to what the admin already controls: which commands other peers tried on this machine, when, how often. A registered peer without the admin key gets `bad-signature` and nothing else. The peer learns that the admin asked (audited). In policy mode `local`, the admin can still read the list; the answer carries `policyMode` so the next command shown is the owner's (`machine policy allow` on that machine).

### CLI

`machine requests <machine>` and `machine requests --all` (admin machine only: it needs the admin key file, asks the passphrase once, signs one request per peer, 30 s lifetime each). Pending list only: the history is the audit log of each machine, read on that machine. A peer that cannot be reached or refuses is reported (`[fail] <name>: <reason>: <message>`), the others are still shown, exit 1.

### Module page

One list for every trusted machine (this one included), with From and To. This machine's rows come from the page source; the others are pulled by the page (`POST /api/modules/machine/requests/remote`, `sensitive`: the app-core PIN; header `x-machine-module`; body `{ machine, request }`, `request` signed in the browser with the unlocked admin key, one per peer, 30 s). The daemon verifies it (admin signature, target, source, dates) before it forwards it and returns the peer rows. Pull: at once, Refresh, and every 15 s while the page is visible; the timer never asks a passphrase and never extends the key's idle time. Key unlocked: signed as above. Key LOCKED: the unsigned `requests-peek` (below, `POST /api/modules/machine/requests/peek`, body `{ machine, limit? }`), so there is no unlock line; the muted line is "Updated <time>, every 15 s". The Unlock button appears only when a machine refused the peek (not a recipient, too old) and offers the signed list (PIN then passphrase). Every machine pulls, admin key or not (`remote.available` is always true); Allow stays admin only. A peer too old to know the frame is one line "update <peer>" (`machine cli update` on it). A peer that does not answer is one line ("Requests of <peer> are not shown: <cause and fix>", unreachable or too old), never an empty list. Allow signs the policy of the machine of the row (decision 76); Deny (no signature) is sent to the machine that holds it (decision 85). The daemon never holds the admin key; the module backend never sees it.

### Allow button (decision 76)

Each pending row of the page has an Allow button on the admin machine in policy mode admin: it is `machine admin allow <this machine> --shell <s> -- <command>` with the signature made in the browser. Design, routes and limits: `app-module-parity.md` P2.2 and threat-model.md "Allow button". Elsewhere the row shows the CLI command and a note.

## Not verified

- Chain behaviour on a log written by an older build (entries without `shell` and `command` on `no-policy` are simply not pending).
- The page rendering in a browser with the real app-core (not registered from this work: checked by the packaged real-server test only).
- Remote view across NAT or through the relay record; tests run on loopback with pinned addresses.

## Requests without the admin key: `requests-peek` (D-requests-peek, decision 178)

User rule: listing needs no passphrase. Unsigned frame `{ "type": "requests-peek", "id": uuid, "limit": 1..100 }`; the answer is the `requests-list` answer (same parser). Authorised when the machine authenticated on the connection is in the target's admin-signed notice-recipients list (the admin chose who may read by signing it; precedent `request-deny`, `allow-set-resolve`). Otherwise `not-a-recipient` with the fix (`machine admin notify-to`); an unreadable list is `recipients-unreadable`; a target without the frame answers `unknown-message`, shown as "update <machine>".

| Gate (in order) | Refusal |
|---|---|
| rate, 30 per minute per peer, before any parsing | `rate-limited` |
| strict shape (no unknown field) | `bad-requests-peek` |
| recipients list | `not-a-recipient`, `recipients-unreadable` |
| replay (the id plays the nonce) | `replay` |
| audit line `requests-peek` written BEFORE the read | `audit-unavailable` |

Nothing is written but the audit line. Allow keeps the admin signature; Deny keeps the recipient gate (no admin key). Clients: `machine requests <m>` and `--all` peek first and sign (one passphrase, explained) only for the peers that refused `not-a-recipient` or `peer-too-old` and only when this machine holds the admin key; a machine without the admin key no longer stops at once. Page: daemon command `remoteRequestsPeek`, route `POST /requests/peek`, class `sensitive` (app-core PIN, like the signed route it replaces: it makes the daemon contact another machine and shows what that machine refused; no body signature exists, only machine and limit reach the daemon). Not verified against a real relay or two real machines (loopback tests only).
