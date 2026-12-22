# Admin key distribution: every enrolled machine holds the encrypted admin key

**Status:** BUILT in the CLI and the daemon (WP1 to WP5, WP7, 2026-12-06); NOT built: the page (WP6), the webcrypto approval builder, the page revoke warning, no real two-machine run. Decision 176 (user: no single holder, the network is distributed and resilient) fixes the goal; decision 177 fixes the mechanism; open irreversible questions: section 8. Builds on: decisions 18, 22, 23, 26, 51, 57; relay-free.md 3.4 (`admin invite` needs the key on the introducer); threat-model.md hard rules 4, 8, 11, T-05, T-36, T-38, AR-7; rows T-131 to T-136.

Citations are `file:line` of the working tree on 2026-12-06. Anything not read in code is marked UNVERIFIED.

## 1. What happens today

| Fact | Source |
|---|---|
| Only `admin init` creates `<configDir>/_secrets_/admin.key.json` (0700 folder, 0600 file, written once, refused when a key exists or a pin exists without the file) | `machine-cli/src/admin.ts:35`, `:78-102`, `:105-116` |
| `admin approve` refuses on a machine without the file: "run this command on the machine that holds the admin key" | `adminApprove.ts:263-264`, same in `adminAllow.ts:135` |
| The approval carries the PUBLIC admin key and its id only (`admin: { v, adminPublicKey, adminKeyId }`), never the encrypted file | `approval.ts:17-29`, built at `adminApprove.ts:418-419` and `machine-webcrypto/src/approvalBuilder.ts:138` |
| The whole approval is sealed to the candidate identity key (ephemeral X25519, HKDF, AES-GCM, context `approval:v2:<candidate uuid>:<random>`); the relay sees one blob | `approval.ts:57-63`, `approvalBuilder.ts:27`, `:139-143` |
| `applyApproval` pins the admin public key, imports the peers, records the serial; it writes no key file | `approval.ts:186-192`, called after the final-code confirmation at `join.ts:579` |
| An approval with an unknown inner field is refused loudly | `approval.ts:145-147` |
| Size cap of an approval: 16 KiB (checked on both builders); documents: 64 KiB | `approvalBuilder.ts:17`, `:144-147`; `machine-core/src/document.ts:29` |
| The page reads the key file through the daemon (`GET /admin-key`, sensitive route) and unlocks it in the browser; the approval is built there | `app-module-machine/src/backend/index.ts:534`, `dsl-lib-machine/src/lib/approveFlow.ts:204` |
| Document kinds: `peer, policy, revocation, notice-recipients, self-registration, aliases`; an unknown kind is refused with "update machine" | `document.ts:26`, `:186-188` |
| README and the code say the file exists on the admin machine only; decision 23 and the `NO_ADMIN_KEY` text say every machine | `README.md:11`, `:438`; `admin.ts:48` ("or enroll this machine to receive the admin key": false today) |
| Rotation of the admin key: decision 26 describes a rotation record; no code exists (search for rotation record, rotate: none); another admin key is refused as "another network" | `admin.ts:331-337`; `_index.md` decision 26 |
| KDF: PBKDF2-SHA256, 600000 iterations minimum (also enforced when READING a file, upper bound 20 million), AES-256-GCM, parameters and hint in the authenticated header; no Argon2 or scrypt because the page cannot load WebAssembly under the app-core CSP | `machine-core/src/adminKey.ts:5-12`, `:101-134`, `:167-178` |
| Passphrase: at least 12 characters, 6 distinct, not digits only; warning below 20; `--generate` gives 100 bits; the strength is NOT stored in the file | `adminKey.ts:30-50`, `:83-87`, `:90-98` |
| Rate limit or audit of unlock attempts: none found (unlock is a local file read in a CLI process or in the browser) | search of `machine-cli/src`, `machine-core/src`; UNVERIFIED for the page |

Answer to "does the approval carry it": no. Sealed to whom: to the candidate, and the content is the public key only.

## 2. Design (decision 177)

| Path | Carrier | What changes |
|---|---|---|
| Enrollment, relay or relay-free | The approval itself, new OPTIONAL inner field `adminKeyFile` (the envelope of the approver, verbatim, never re-encrypted) | Same seal, same size cap, same final-code comparison. Relay-free needs no new frame: the `approved { approval }` frame of relay-free.md 3.1 is this approval |
| Machines already enrolled | New document kind `admin-key-copy`, signed by the admin key (new domain `machine/admin-key-copy/v1`), sealed to the addressee identity key, bound to its uuid, same envelope as the other kinds | Delivered by the existing paths: direct `deliver-document`, carriers, relay inbox (hard rule 11 unchanged) |

Rules shared by both paths (one function `checkAdminKeyCopy(envelope, pin)` in `machine-core`, extracted from the checks that run before key derivation at `adminKey.ts:158-178`):

- The envelope is well formed: version 1 or 2 consistent with the hint, kdf name and cipher name known, iterations between `MIN_ITERATIONS` and `MAX_ITERATIONS`, salt and iv of the right size, hint printable ASCII (it reaches a terminal), at most 2 KiB (estimate: about 0.4 KiB, UNVERIFIED).
- `envelope.publicKey` equals the admin key pinned on the receiver (or the one in the approval being confirmed): a copy of another key is refused, never stored.
- Stored only AFTER the human confirmed the final code (enrollment: next to `applyApproval`, `join.ts:579`) or accepted the document (migration). A refused code leaves nothing on disk.
- Never overwrites: an existing file with the same bytes is a no-op, an existing file with the same public key but other bytes is kept with a `[warn]`, another public key is refused (`assertPinCompatible` rule).
- The approver copies its own file as it is: the passphrase is never asked for the copy and never travels; all copies share one passphrase (decision 26).

Missing copy is never silent (P-2): a new machine whose approver is an older build gets `[warn] no encrypted admin key was received: this machine cannot administer or introduce; ask a machine that has it to run machine admin share-key`, and `machine status` shows `admin key copy: absent`. An older candidate build refuses an approval that carries the field (`approval.ts:145-147`): the approver names "update machine" (to add to the message). The relay cannot strip or add the field: the approval is sealed as a whole.

Hard rule 4 (amended 2026-12-06, user decision D-keycopy-all-machines): a copy adds no registration, pair secret or policy, but it widens who can sign (anyone with the passphrase on that machine), so it travels ONLY inside an admin-signed document (kind `admin-key-copy`) or inside the sealed approval of a machine that holds the file, never unsigned. The rule text in threat-model.md says so.

## 3. Migration of the machines already enrolled

Which of the four holds `admin.key.json` today: UNVERIFIED (check `<configDir>/_secrets_/admin.key.json` on each; call the holder H).

| Step | Where | What |
|---|---|---|
| 0 | all | Update `machine`: an older build refuses the new kind and says so |
| 1 | H | `machine admin share-key --to thinkcentre,mac-m2,midgard2`: names are explicit, there is no `--all`; one passphrase typed once signs one document per addressee; a file under `SHARED_COPY_ITERATIONS` is NOT refused: after the y/N per machine, `share-key` says why (a stolen copy is guessable offline, no attempt limit) and what changes (a NEW passphrase replaces the current one; the current one may also be kept with Enter; copies already sent are unchanged), shows the unlock time at the floor (one timed unlock, same estimate as `key measure`), asks y/N, runs the re-encrypt step (the rule, the advice and an example phrase are said BEFORE the first new-passphrase prompt) and goes on with the passphrase held in memory. The 20-character rule is a single `[warn]` (user decision 2026-12-22: a stolen copy of a short passphrase is guessable offline, the iteration count only slows it; advice: 20+ characters or the generator), never a refusal; the general minimum (12 characters, 6 distinct) still refuses. The 2400000 floor stays. Every refusal (N, no terminal, new passphrase under 12) is `[fail]` cause + `Fix:` + `Details:`, file untouched (OQ-2 option b, D-keyfile-reencrypt, MACH-138); one y/N per machine, naming it; a machine recorded as holding a copy is SKIPPED with one `[warn]` (sent time in local clock, via approval or share-key) and the others go on (MACH-154); when every named machine holds one it is `[fail]` + `Fix:` listing them with `--resend`; `--resend` skips nobody; the final summary names the machines sent and skipped; retries and fixes never name a skipped machine; a target that ANSWERS and refuses (e.g. `install-refused` `file-exists`) is never `[ok]`: per machine `[warn]` (another machine took the copy) or `[fail]` (none did) with the target's reason as cause and its advice turned to the sender as `Fix:` (`--resend` named), nothing recorded in the ledger or audited, summary `N delivered, N left at the relay, N refused`, exit 1 only when no machine got the copy, `--json` carries `refused` (reason + message) (MACH-159) |
| 2 | each addressee | The daemon verifies (pinned admin signature, uuid, kind, `checkAdminKeyCopy`) and stores it as PENDING only; `machine status` prints `[warn] an encrypted admin key copy from <H> is waiting: machine admin key accept` |
| 3 | each addressee | `machine admin key accept [<code>]`: no code = the only waiting copy, or a numbered list (1, 2, 3 with sender and local date) and the number typed; then shows sender, date, key id, hint, iterations, asks y/N, then optionally the passphrase to test it (recommended: a wrong or foreign copy is found now, not at the first approval); on yes the file is written 0600 and the audit log gets the line |
| 4 | any | `machine admin key reject [<code>]` deletes the pending copy (no code: same pick, then y/N; with a code: at once); no copy leaves the machine in any case |
| 4a | any | A person reads and types the SHORT CODE of a copy: 10 lowercase letters and digits (base32 of the same 16 hash bytes as the wire id, never `-` or `_`). `accept`/`reject` take the code, a prefix of it (4 characters or more, any case), or the old 22-character id or a prefix of it; none or several matching is `[fail]` with the codes and a Fix. The wire id, `ID_PATTERN` and the audit log keep the 22-character id. No terminal: `[fail]` with the explicit command |

pc-wfollonier (policy mode `local`, decision 68): receiving a copy is independent of the mode in the design (T-38 (d) refuses admin-signed POLICY documents, a different kind; the daemon path for the new kind is UNVERIFIED). Recommendation: not sent unless the user names it (`--to` makes that explicit), see OQ-1.

Rights check: nothing in the migration widens a registration, pair secret or policy; the document needs an unlocked admin key (rule 4) and a human accept on the receiving machine (P-5).

## 4. Revocation and rotation

A copy cannot be recalled. Revoking a machine (T-06) stops its peer rights but leaves the encrypted file on it.

| Situation | What the user must do |
|---|---|
| Revoked machine, passphrase of 20 or more random characters (or generated) | Nothing more; the file is a 100-bit guessing target |
| Revoked or stolen machine, shorter passphrase | Re-initialize (decision 26): new `admin init`, enroll every machine again. Changing the passphrase does NOT help: the stolen file and old passphrase still open the same key |
| Rotation without re-initializing | Not built (decision 26 record only); not needed for the first release |

`machine admin revoke` prints a `[warn]` naming the machine as a holder of a copy (it knows from its approvals and `admin-key-copy` ledger entries; UNVERIFIED for machines enrolled before) and the line above. Revoke never forces a rotation (decision 177).

## 5. Unlock rate limit and audit

An offline attacker holds the file and needs no process of ours: a rate limit cannot slow it, only the KDF cost and the passphrase can (T-131). So: no rate limit is built. Audit lines that mean something: `admin-key-copy-sent` (addressee, key id) on the sender, `admin-key-copy-received`, `-accepted`, `-rejected`, `-refused` (reason) on the receiver; never the file, the hint or the passphrase (hard rule 8). A counter of failed unlocks in `machine status` would only reveal a same-user process guessing through our own CLI; optional, last work package.

## 6. Threat rows

T-131 to T-136 in threat-model.md (offline guessing per copy, stolen machine, hostile introducer or approver, copy in transit, downgrade or omission, unsolicited document). AR-7 stays the accepted residual; its text already says "a copy of the admin key on every machine".

## 7. TDD plan and work packages

Status 2026-12-06 (second pass): WP1 BUILT. WP2 PARTIAL: CLI approver and receiver built; NOT built: webcrypto `buildApproval` and page `/admin-key` pass-through (a page approval carries no copy), and the approval path does not apply the re-encrypt rule of WP7 (it sends the file as it is). WP3 BUILT (machine-core `adminKeyCopyDocument.ts`: kind, strict payload, domain `machine/admin-key-copy/v1`, sealed to the addressee, 2 KiB file cap, 7 days of life (my value, the spec said "like every kind"), id from addressee and file; the webcrypto twin knows the kind and refuses to build one). WP4 BUILT in the CLI and the daemon (pending store `_secrets_/admin-key-copy.pending.json`, at most 8 copies, `machine admin key [list|accept|reject]`, `[warn]` line in `machine status`, audit lines `admin-key-copy-received`, `-accepted`, `-rejected`). WP5 BUILT (`machine admin share-key --to <names> [--resend]`, ledger `admin-key-copies.json`, audit `admin-key-copy-sent`). WP6 section 4 (revoke warning) BUILT in the CLI only. WP7 BUILT: `machine admin key reencrypt` and `machine admin key measure`; `SHARED_COPY_ITERATIONS` = 2400000 is a STARTING value (4 times the old minimum), to be fixed from one `measure` on the slowest machine; the page pending banner (spec WP6) and the relay-free end to end (WP5 of the table) are NOT built. The table numbering below is the original one.

Order matters: each package starts with failing tests (P-7).

| WP | Content | Tests first |
|---|---|---|
| 1 | `machine-core/src/adminKeyCopy.ts`: `checkAdminKeyCopy`, shared shape checks extracted from `decryptEnvelope` (no behaviour change of `decryptAdminKey`) | wrong public key, iterations below and above the bounds, bad salt or iv size, v1 with hint, v2 without hint, hint with control characters or over 80, oversize, extra field; existing `adminKey` tests unchanged |
| 2 | Approval carries it: optional `adminKeyFile` in `Approval` and `KEYS`; CLI sealer (`adminApprove.ts:418`), webcrypto `buildApproval` (+ `CandidateImport` untouched), page passes the `/admin-key` text; `checkApproval` returns it; `applyApproval` writes it after the confirmation; `[warn]` and `status` line when absent; fix `admin.ts:48` and README `:11`, `:438` | round trip CLI and page with equal result (parity test); relay double sees no envelope; nothing written when the code is refused; absent field warns; an older-shape approval still applies; existing different file kept; another public key refused; size cap still checked; `join --resume` after a crash does not write twice |
| 3 | Document kind `admin-key-copy`: `DOCUMENT_KINDS`, payload check, domain, builder (CLI signing path of `unlockAdminKey`, page builder), verify in `documentApply.ts`, pending store, audit lines | forged signature, other `to`, other key, expired, replayed (idempotent), unknown field, kind refused with "update machine" by an old build, not applied by a local-mode machine without being accepted |
| 4 | CLI: `machine admin share-key --to`, `machine admin key accept|reject|status`, `status` line, revoke warning (section 4) | `--to` required and refuses unknown names, the passphrase warning below 20, accept with a wrong passphrase test fails loudly and keeps the pending copy, no passphrase or hint in any log (grep test, hard rule 8) |
| 5 | Relay-free: `admin invite` precondition reads the file (relay-free.md 3.4); R-B end to end with a relay double that throws: join gets the copy | introducer without the file stops before opening the window; N holds the file after the final code |
| 6 | Page: pending-copy banner and accept (parity P1 and P2, `app-module-parity.md`); `npm run check:layout` before any dialog change | scenarios for pending, accepted, wrong passphrase |
| 7 | Optional: failed-unlock counter in `status`; `machine admin passphrase` (re-encrypt a copy, needed by OQ-2 option b) | per the command |

Dependencies: 1 before 2 and 3; 2 before the relay-free end to end (5); 3 and 4 before the migration of section 3; the rule 4 amendment confirmed before 3 ships (rule 10 of the model); OQ-1 and OQ-2 answered before the FIRST real copy leaves a machine (not before the code is written).

## 8. Open questions (irreversible only)

| # | Question | Why it cannot be undone |
|---|---|---|
| OQ-1 | Does the work laptop pc-wfollonier receive a copy? | ANSWERED by the user 2026-12-06: every machine may hold one, the laptop included; delivery stays explicit (`--to`) |
| OQ-2 | What is the copy before the first one leaves: today's file or a stronger re-encrypted one? | DECIDED 2026-12-06: re-encrypted (option b), 4 times today as a starting value, final number from `machine admin key measure` (open) |

| # | Options | Recommendation |
|---|---|---|
| OQ-1 | A: no copy for the work laptop (3 holders, still no single point); B: a copy only when the user names it; C: a copy like the others (literal decision 176) | A now, B later if the user wants to administer from it; the network stays resilient with the other holders, and A can be turned into B, B cannot be undone |
| OQ-2 | a: ship the file as it is; b: H re-encrypts first (`share-key` offers it when the iterations are under the new target; a passphrase under 20 characters only warns, 2026-12-22), then ships; c: a memory-hard KDF (impossible in the page under the CSP, `adminKey.ts:5-7`, so it would drop the page unlock) | b, with a target taken from ONE timed unlock on the slowest machine (a proposal of 4 times today, 2.4 million, is unmeasured); today no copy exists elsewhere, so re-encrypting on H costs nothing now |

Reversible, decided in 177 and not open: carrier and format, document kind, pending plus accept, no rate limit, revoke warns and never forces a rotation, rotation record unbuilt, no `--all`.
