// Parity map (P0 of .claude/specs/2026-11-13_machine-network/app-module-parity.md): every command of the CLI help against the admin page module
// (packages/app-module-machine). parity.test.ts fails when a command of cliHelp.ts `allCommandIds()` has no entry here, when an entry names a command
// that no longer exists, when a `module` route is not registered in app-module-machine/src/backend, or when a reason is too short.
//
// How to add a command: add its id (as the help prints it: `status`, `admin allow`) with ONE of
//   module   { kind: 'module', route: ['/path'] }       the backend registers these paths (the test checks); `note` says what is not covered
//   cli-only { kind: 'cli-only', reason }                the module will never offer it, say why
//   planned  { kind: 'planned', item, reason }           not built yet: the item of the spec (app-module-parity.md section 4), and why it is not built
// A `module` entry means the route exists at the time of writing, not that the page covers every flag of the command: the `note` names the gaps.
export type Parity = { kind: 'module'; route: string[]; note?: string } | { kind: 'cli-only'; reason: string } | { kind: 'planned'; item: string; reason: string };

const FILE_MODE = 'file mode (no relay): it works on files of this machine, which a page has no use for';
const UNASSIGNED = 'unassigned: not in app-module-parity.md section 2, needs a decision';

// @formatter:off
export const PARITY: Record<string, Parity> = {
  // Top-level commands
  'setup': { kind: 'cli-only', reason: 'creates the first identity, the admin key and the module registration itself: it runs before the module exists (spec section 4)' },
  'init': { kind: 'cli-only', reason: 'creates the identity key and the UUID, a bootstrap step that runs before the module exists (spec section 4)' },
  'status': { kind: 'module', route: ['/status'], note: 'the route answers the daemon status; what a page shows of it is not verified here' },
  'list': { kind: 'module', route: ['/machines'], note: 'self, peers and aliases; presence and addresses are P1.2' },
  'resolve': { kind: 'cli-only', reason: 'a reference lookup for scripts: the Machines page already shows names, aliases and uuids (spec section 2, row 6)' },
  'allowed': { kind: 'module', route: ['/allowed'], note: 'the Allowed page reads what each machine allows; the answer carries the deny list (`policy.blocked`), shown by the page once it is built (P2.9)' },
  'run': { kind: 'planned', item: 'P3.5 run', reason: 'a command execution on a peer needs a fresh confirmation and a decision on the output (spec decision 5), phase 3' },
  'batch-allow': { kind: 'cli-only', reason: 'the CALLER side of a set of commands: a tool or an agent sends its manifest from its own machine (--check, send, --status, --withdraw, --wait); the page is the admin side of the same set, see `admin allow-set` (P2.11)' },
  'send': { kind: 'planned', item: 'distributed-mode.md step 7', reason: 'the CLI surface the task, queue and flow wrappers call (direct message to one machine, no quorum); no page decides yet whether the app shows or sends messages' },
  'outbox': { kind: 'planned', item: 'distributed-mode.md step 7', reason: 'lists and flushes the messages waiting for an ack; a page view of the outbox is not specified yet' },
  'inbox': { kind: 'planned', item: 'distributed-mode.md step 7', reason: 'lists and removes the messages received from other machines (a local file); a page view of the inbox is not specified yet' },
  'distribute': { kind: 'planned', item: 'ordered-log demo (wrapper-contract.md)', reason: 'submits commands to the ordered log and lists the replicated demo notes; no page decides yet whether the app shows them' },
  'run-defaults': { kind: 'planned', item: UNASSIGNED, reason: 'a local setting of how `machine run` waits, only meaningful with `run` in the page (P3.5)' },
  'carry': { kind: 'cli-only', reason: 'a LOCAL owner switch of this machine (hold documents for other machines on/off, exclude a machine as carrier): like hold-limits, no spec item decides a page edits it (carriers.md D-C10); the status row is shown by `status`' },
  'hold-limits': { kind: 'planned', item: UNASSIGNED, reason: 'a local owner setting of how many requests this machine holds; no spec item decides if the page edits it' },
  'ping': { kind: 'planned', item: 'P1.9 ping view (no machine), P3.4 ping a machine', reason: '/health covers a similar set of checks but is not the list of `ping`, and the channel test to a peer is phase 3' },
  'daemon': { kind: 'cli-only', reason: 'runs the daemon the page depends on: started by orch or by the user, never from the page (spec section 4)' },
  'stop': { kind: 'planned', item: 'P3.6 stop (likely not offered)', reason: 'stopping the daemon would kill the backend of the page itself; probably never offered' },
  'join': { kind: 'cli-only', reason: 'candidate side of the enrollment: the machine is not enrolled yet, so the module cannot exist on it (spec section 4)' },
  'requests': { kind: 'module', route: ['/requests', '/requests/remote', '/requests/peek', '/hold-progress/:machine/:id', '/allow', '/deny', '/dismiss-notice'], note: 'the Requests page: list, remote list of the peers (signed, or the unsigned peek while the key is locked), hold progress, Allow, Deny, Dismiss' },
  'log': { kind: 'module', route: ['/activity'], note: 'the Activity page (the commands this machine sent and received)' },
  'wake': { kind: 'planned', item: 'P2.5 wake now + peer connect', reason: 'sends UDP packets from the backend process and needs a sensitive route; not built yet' },
  'network': { kind: 'cli-only', reason: 'a local, manual choice of which connections file this machine uses (decision 198); a page running on the same machine has no use for switching it' },
  'wake-info': { kind: 'planned', item: 'P1.6 wake / connect view + wake-info', reason: 'a read-only checklist, not built yet' },

  // machine admin
  'admin': { kind: 'module', route: ['/candidacies'], note: 'the Candidacies page lists the candidacies waiting for approval' },
  'admin init': { kind: 'cli-only', reason: 'creates the admin key and its passphrase: the browser only unlocks a key, a bootstrap step (spec section 4)' },
  'admin login': { kind: 'module', route: ['/admin-login', '/admin-login/cancel'], note: 'start, status and cancel of the console login; the other flags of the command (--relay, --force, --full-access, <code>) are not verified in the route' },
  'admin approve': { kind: 'module', route: ['/candidacies/:id/approve', '/candidacies/:id/reject', '/approve-context/:uuid', '/approve-distribute', '/approval-codes', '/introduction/candidates', '/introduction/candidates/:id/approve', '/introduction/candidates/:id/reject'], note: 'approve and reject of one candidacy (the relay ones on the Candidacies table; the machine that joined through the acceptance window of this machine in the "Add a machine" card: its documents ride its introduction session, `introductionId` of /approve-distribute); the flags of the command (--days, --verbose, --relay) are not verified in the routes' },
  'admin revoke': { kind: 'module', route: ['/revoke', '/revoke-context/:uuid'], note: 'with no admin relay token the documents go straight to the online machines and the offline ones are named (relay-free.md section 10); the page shows an offline machine as not delivered (no separate offline state in the page contract yet), and keeps its documents for the retry' },
  'admin rename': { kind: 'module', route: ['/rename', '/rename-context/:uuid'], note: 'with no admin relay token the documents go straight to the online machines and the offline ones are named (relay-free.md section 10); an offline machine is shown as not delivered on the page' },
  'admin alias': { kind: 'module', route: ['/aliases', '/aliases-context'], note: 'changes the network aliases list signed in the page; list, rm and send as separate actions are not verified; with no admin relay token the documents go straight to the online machines and the offline ones are named (relay-free.md section 10)' },
  'admin allow': { kind: 'module', route: ['/allow/:machine', '/allow'], note: 'DIFFERENCE (MACH-257, MACH-256): --max-entries <n> (the cap of a policy list, body version 7) and --remove --index <n>,<n>,... (several entries, one signature) are CLI only until the page step: the page has no cap setting and its cap error has no Remove action yet (the multi-select Remove of the Allowed page signs several entries already); DIFFERENCE (MACH-194 P6a): the CLI sends `--remove` by text as a signed increment (no read) to a machine known to hold restrictions, the page (P6b) still signs a whole policy; DIFFERENCE until MACH-174 D: the CLI builds on the policy READ from the machine (one unlock, an explicit choice when it cannot be read); the page still builds on the verified copy held here and says so in its notes; add an entry from the Requests rows; per the spec status of P2.2 --remove has no UI and --list needs the Policy page (P1.3); with no admin relay token the documents go straight to the online machines and the offline ones are named (relay-free.md section 10), except that a policy allowed from the page to an offline machine is answered with a relay-error that says it is recorded and the command to send it (the page contract has no offline delivery yet)' },
  'admin resend': { kind: 'module', route: ['/delivery-retry'], note: 'retry of the documents of an approval, revocation, rename or aliases change; `--policy <signed.json>` (a file) is not offered; with no admin relay token the documents go straight to the online machines and the offline ones are named (relay-free.md section 10)' },
  'admin policy': { kind: 'planned', item: 'MACH-174 D', reason: '`refresh` reads the policy a machine enforces now and keeps it as the verified copy (policy-read frame signed by the admin key); the page needs the machine/policy-read/v1 signer domain in machine-webcrypto and a route that forwards the signed read, then offers it as "Reload policy" in the machine row and runs it before every Allow' },
  'admin policy ops': { kind: 'planned', item: 'MACH-194 P6b', reason: 'lists what became of the restrictions signed here (op-status, unsigned); the page needs the browser op builder and a route that forwards the question, P6b' },
  'admin policy reset': { kind: 'planned', item: 'MACH-194 P6b', reason: 'the repair signs a whole policy that carries a reset token: the page needs the machine/policy-read/v2 signer domain in machine-webcrypto and a route that forwards the extended read, P6b' },
  // One passphrase signs a policy body per machine from a manifest: a terminal-only batch, the page signs one policy at a time
  'admin allow-set-all': { kind: 'cli-only', reason: 'one passphrase signs one policy body per machine from a manifest file (MACH-282) and, with --message-right, the network-wide message rights (MACH-296); the page signs one policy per Allow' },
  'admin allow-set': { kind: 'module', route: ['/requests', '/requests/remote', '/allow-sets/resolve', '/allow/:machine', '/allow'], note: 'P2.11: one card per set on the Requests page (the sets ride GET /requests and POST /requests/remote), a checkbox per entry, ONE Allow signs ONE policy in the browser (POST /allow), then POST /allow-sets/resolve marks the entries not ticked as declined; Deny set is the same route with deny. Not on the page: --renew (an expired entry is renewed by the prune of the same signature), --all-entries as a separate action (tick every box), the policy mode local' },
  'admin block': { kind: 'planned', item: 'P2.9 deny list', reason: 'signing a policy with a deny entry needs the webcrypto twin of the edit and a dialog; the Allowed page only displays it in v1. The CLI sends a block as a signed increment to a machine known to hold restrictions (MACH-194 P6a); the page op builder is P6b' },
  'admin actor-test': { kind: 'cli-only', reason: 'a setup step of a real-run check of the actors, from a terminal' },
  'actor': { kind: 'cli-only', reason: 'a local owner setting that names a program to run on this machine: never from a page (decision 207)' },
  'actor set': { kind: 'cli-only', reason: 'the same: a program to run is never taken from a page (decision 207)' },
  'actor remove': { kind: 'cli-only', reason: 'the same local owner setting (decision 207)' },
  'actor list': { kind: 'cli-only', reason: 'the same local owner setting (decision 207)' },
  'admin cmd-alias': { kind: 'planned', item: 'command-aliases.md phase 2', reason: 'the page shows the aliases read-only (Allowed page) and allows a command that uses one; defining or changing an alias is a CLI signing in phase 1 (the browser editor is phase 2)' },
  'admin forget-relay-record': { kind: 'planned', item: 'P3.1 forget-relay-record', reason: 'a relay record deletion with the admin token, phase 3 admin extra, not built yet; the one admin command that only edits the relay: with no relay it says there is nothing to forget and names `machine admin revoke`' },
  'admin invite': { kind: 'module', route: ['/introduction', '/introduction/close'], note: 'POST /introduction opens the window (PIN shown once in the answer), POST /introduction/close closes it, GET /introduction is the read-only state; the "Add a machine" card of the Candidacies page (P2.10) holds the PIN in its state only and approves or rejects the machine that joined (`machine admin approve`, routes under /introduction/candidates). Not in the Candidacies TABLE (P1.12): the machine that joined is in the card, not a row of the relay list (relay-free.md section 10)' },
  'admin share-key': { kind: 'cli-only', reason: 'works with no admin relay token (an offline machine is named and not recorded as holding a copy); sends the encrypted admin key from a machine that holds it; the CLI unlocks the key file with a typed passphrase and confirms each machine by name, a page flow (WP6 of admin-key-distribution.md: pending banner and accept) is not built' },
  'admin key': { kind: 'cli-only', reason: 'accept and reject of a pending copy, re-encrypt and measure of the key file work on _secrets_/admin.key.json, which the page only reads to unlock; the pending-copy banner and accept are WP6 of admin-key-distribution.md, not built' },
  'admin pin': { kind: 'cli-only', reason: FILE_MODE },
  'admin register': { kind: 'cli-only', reason: FILE_MODE },
  'admin sign-policy': { kind: 'cli-only', reason: 'signs a policy draft FILE and sends it (directly when the target is online; with no admin relay token an offline target is named, exit 0): the page signs through /allow instead' },
  'admin notify-to': { kind: 'planned', item: UNASSIGNED, reason: 'chooses who receives the notices of held requests; the /allow route carries a signed recipients list but no page edits it' },
  'admin message-rights': { kind: 'planned', item: 'distributed-mode.md step 5/6', reason: 'signs which machine may send which topic to which receiver; each change is sent to the other machines as a message-rights document; no page' },

  // machine peer
  'peer': { kind: 'module', route: ['/machines'], note: 'the bare group shows what `machine list` shows' },
  'peer info': { kind: 'cli-only', reason: FILE_MODE },
  'peer import': { kind: 'cli-only', reason: FILE_MODE },
  'peer connect': { kind: 'planned', item: 'P1.6 (--show), P2.5 (set, --remove)', reason: 'connections.json has no daemon command and no route yet; a pinned address redirects commands, so it needs a sensitive route' },
  'peer forget-record': { kind: 'planned', item: 'P2.8 alias set/rm, forget-record', reason: 'resets anti-rollback state, needs a sensitive route; not built yet' },

  // machine discovery
  'discovery': { kind: 'cli-only', reason: 'a local owner setting of the daemon and a scan from a terminal: enable, disable and scan stay CLI, no page line (lan-discovery.md 7)' },
  'discovery view': { kind: 'cli-only', reason: 'the same: the state is a status line of the CLI (lan-discovery.md 7)' },
  'discovery enable': { kind: 'cli-only', reason: 'a local owner setting that opens a UDP socket: never from a page (lan-discovery.md 7)' },
  'discovery disable': { kind: 'cli-only', reason: 'a local owner setting of the daemon, not offered by a page (lan-discovery.md 7)' },
  'discovery scan': { kind: 'cli-only', reason: 'sends datagrams from the machine of the person at a terminal: no page use (lan-discovery.md 7)' },
  // machine startup
  'startup': { kind: 'planned', item: 'P1.7 startup status', reason: 'reading the orch job needs a backend that spawns or reads orch; not built yet' },
  'startup status': { kind: 'planned', item: 'P1.7 startup status', reason: 'reading the orch job needs a backend that spawns or reads orch; not built yet' },
  'startup enable': { kind: 'planned', item: 'P2.6 startup enable/disable', reason: 'creates the login job through orch, needs a sensitive route; not built yet' },
  'startup disable': { kind: 'planned', item: 'P2.6 startup enable/disable', reason: 'ends the daemon the page depends on, needs a sensitive route and a clear message; not built yet' },

  // machine cli
  'cli': { kind: 'planned', item: 'P1.8 updates', reason: 'installed and latest version: /status carries the daemon version only, no page yet' },
  'cli version': { kind: 'planned', item: 'P1.8 updates', reason: 'installed and latest version: /status carries the daemon version only, no page yet' },
  'cli update': { kind: 'planned', item: 'P3.3 cli update / rollback', reason: 'installs a published version, needs a fresh confirmation (T-23); phase 3' },
  'cli rollback': { kind: 'planned', item: 'P3.3 cli update / rollback', reason: 'reinstalls the previous version, needs a fresh confirmation (T-23); phase 3' },
  'cli self-check': { kind: 'planned', item: 'P1.8 updates (self-check)', reason: '/health runs another list of checks and there is no page for the install checks yet' },
  'cli logs': { kind: 'planned', item: 'P1.8 updates (logs tail)', reason: 'a read of the updater and daemon log, not built yet' },
  'cli post-update': { kind: 'cli-only', reason: 'a hook run by the updater after an update, internal and never useful from a page (spec section 4)' },
  'cli register': { kind: 'cli-only', reason: 'offers the module to app-core: if the page is seen, the module is already registered (spec section 4)' },

  // machine policy
  'policy': { kind: 'planned', item: 'P1.3 policy per machine', reason: 'the mode is in /status but no page shows the installed policy of this machine' },
  'policy install': { kind: 'cli-only', reason: FILE_MODE },
  'policy allow': { kind: 'planned', item: 'P2.7 policy mode local', reason: 'mode local signs with a local key the webcrypto package cannot sign with yet (no LOCAL_POLICY_DOMAIN), so the page cannot do it' },
  'policy block': { kind: 'planned', item: 'P2.7 policy mode local', reason: 'mode local signs with a local key the webcrypto package cannot sign with yet' },
  'policy allow-set': { kind: 'planned', item: 'P2.7 policy mode local', reason: 'MACH-168: the set of a machine in mode local is approved on that machine from the CLI (one review, the local passphrase); the page cannot sign with the local key yet' },
  'policy deny-set': { kind: 'planned', item: 'P2.7 policy mode local', reason: 'MACH-168: the CLI form for the machine that holds the set (no key, no passphrase); the Requests page has its own Deny set (POST /allow-sets/resolve), not checked here for a machine in mode local' },
  'policy cmd-alias': { kind: 'planned', item: 'P2.7 policy mode local', reason: 'mode local signs with a local key the webcrypto package cannot sign with yet' },
  'policy local': { kind: 'planned', item: 'P2.7 policy mode local', reason: 'creates the local policy key with a second passphrase; webcrypto lacks the local domain, not built yet' },
  'policy delegate': { kind: 'planned', item: 'P2.7 policy mode local', reason: 'gives the list back to the admin with the local passphrase; webcrypto lacks the local domain, not built yet' },

  // machine install
  'install': { kind: 'cli-only', reason: 'a local command run in a terminal on the machine, never remotely, and it asks the sudo password itself (help of `machine install`)' },
  'install status': { kind: 'cli-only', reason: 'the state of the local installables (sudo rules and files); no spec item makes the page show it' },
  'install suspend': { kind: 'cli-only', reason: 'installs root-owned files through the sudo password typed in a terminal, which a page cannot ask' },
  'install idle-suspend': { kind: 'cli-only', reason: 'installs root-owned files and a systemd timer through the sudo password typed in a terminal, which a page cannot ask' },

  // machine audit
  'audit': { kind: 'planned', item: 'P1.5 audit history (list + verify)', reason: 'the group itself only prints its subcommands; the page needs a daemon command that runs the verification of machine-core over the segment files' },
  'audit verify': { kind: 'planned', item: 'P1.5 audit history (list + verify)', reason: 'the same pure verification (machine-core auditSegments) can serve a page once a daemon command exposes it; no route reads the archive folder yet' },
  'audit prune': { kind: 'cli-only', reason: 'deletes history, needs the daemon stopped (it holds the chain head) and a y/N a person answers in a terminal' },
  'audit migrate': { kind: 'cli-only', reason: 'a one-time local repair of an oversized file that needs the daemon stopped; the daemon migrates by itself at start' },
};
// @formatter:on
