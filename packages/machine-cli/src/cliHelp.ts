// Contextual help of the command groups (admin, peer, startup, cli, policy): `machine <group> --help`, `machine <group> help`,
// `machine help <group>` and `machine <group> <sub> --help`. Pure text: no configuration directory, no daemon, no relay (decision 66).
import { HELP_TOPICS } from './cliHelpTopics.js';
import type { UsageProblem } from './cliTypes.js';

interface SubHelp {
  name: string;
  /** What follows `machine <group> `. */
  usage: string;
  /** One line: what it does. */
  text: string;
  /** The arguments and options that apply, one line each. */
  options?: string[];
  examples: string[];
}

interface GroupHelp {
  name: string;
  summary: string;
  /** What `machine <group>` alone does. */
  bare: string;
  subs: SubHelp[];
  /** 2 or 3 examples of the group, shown by the group help. */
  examples: string[];
}

const GLOBAL = ['--config-dir <path>   configuration directory (default: MACHINE_CONFIG_DIR or ~/.config/machine)', '--json               machine-readable output, one JSON document (where the command supports it)'];

const GROUPS: GroupHelp[] = [
  {
    name: 'admin',
    summary: 'administration of the network, on the machine that holds the admin key',
    bare: 'lists the candidacies waiting for approval (read-only: nothing is asked, nothing is approved)',
    subs: [
      {
        name: 'init',
        usage: 'init [--generate] [--hint <text>]',
        text: 'create the admin key on this machine (you choose its passphrase)',
        options: ['--generate   a random passphrase (100 bits, shown once) instead of a chosen one', '--hint <text>   hint shown above every passphrase prompt (max 80 printable ASCII characters, stored in clear)'],
        examples: ['machine admin init', 'machine admin init --generate'],
      },
      {
        name: 'login',
        usage: 'login [<code>] [--relay <url>] [--force] [--full-access]',
        text: 'get the admin token of the relay (confirmed once in the relay console)',
        options: ['<code>   a pairing code of the relay console (scripts); without it a code is shown to confirm in the console', '--relay <url>   the relay (named once, then the stored one is reused)', '--force   replace the saved admin token', '--full-access   explicit opt-in to a FULL-ACCESS token (it can also manage tokens)'],
        examples: ['machine admin login --relay relay.example.com', 'machine admin login 12345678 --relay relay.example.com'],
      },
      {
        name: 'approve',
        usage: 'approve [<id>] [--relay <url>] [--days <n>] [--reject] [--verbose]',
        text: 'list the pending candidacies, or approve one (details, y/N, passphrase, security code)',
        options: ['<id>   the candidacy (a unique prefix is enough); with exactly one pending it is optional', '--days <n>   limit the registration to n days, 1 to 3650 (default: no expiry, until you revoke it; after the limit the machines stop trusting it until you approve it again)', '--reject   refuse the candidacy (needs the id, no passphrase)', '--verbose   also show the candidacy code'],
        examples: ['machine admin approve', 'machine admin approve k3Fz', 'machine admin approve k3Fz --reject'],
      },
      {
        name: 'invite',
        usage: 'invite [--minutes <1..15>] [--no-wait] | invite --close',
        text: 'open the introduction window of this machine, so that a NEW machine can join through it with no relay: prints a 4-digit PIN (shown once) and the address; the approval is `machine admin approve`',
        options: [
          '--minutes <n>   how long the window stays open, 1 to 15 (default 15, the longest a PIN lives: it can only be shortened); it also closes at the first decision, with Ctrl-C, with --close, after 3 wrong proofs, or when the daemon stops (a restart closes it: memory only)',
          '--no-wait   open it and return (the window stays open; `--close` closes it); without it the command stays until the window ends and prints one timestamped line per event (a scan answered, a connection with its address, a wrong PIN with its attempt number, the PIN accepted); the same events go to the audit log (`machine log`: introduction-connected, introduction-scanned, introduction-failed with its cause)',
          '--close   close the window of this machine',
          'the PIN   4 random digits (leading zeros kept), single use, printed on stderr only (never stdout, a log or a file); it is typed on the new machine at a VISIBLE prompt (a temporary code, single use, 15 minutes, 3 tries: not a password), never as an option or an environment variable. 3 wrong PINs void it',
          'needs   the daemon running here (the window is in its memory) and the encrypted admin key on this machine (otherwise it stops before opening: run it on a machine that holds the key, or `machine admin share-key` one here)',
          'the PIN creates no right   it only lets ONE stranger knock and ask: nothing is enrolled before `machine admin approve` (admin passphrase) and the security code compared on the new machine',
        ],
        examples: ['machine admin invite', 'machine admin invite --minutes 5 --no-wait', 'machine admin invite --close'],
      },
      {
        name: 'revoke',
        usage: 'revoke <machine>',
        text: 'revoke a trusted machine (y/N, passphrase), tell the other machines (directly when online, else through the relay inbox; with no admin relay token the offline ones are named with the command to run later)',
        options: [
          '<machine>   name, alias, uuid or unique uuid prefix',
          'a copy of the admin key   a machine that was sent one keeps the file: revoking stops its peer rights but cannot recall it, and does NOT rotate the admin key. With a passphrase of 20 or more random characters (or a generated one) nothing more is needed; with a shorter one, re-initialize (a new `machine admin init`, then enroll every machine again). Changing the passphrase does NOT help: the stolen file and the old passphrase still open the same key',
          'the result   one line per machine: "told now" (reached directly), "will be told when it is back" (the relay inbox holds it, the machine takes it at its next inbox check), "offline, not told yet" (not reachable and no relay inbox: run `machine admin resend <uuid>` when it is back, safe to run again), "not told: failed (details below)" (the error lines below name the cause and the fix, exit 1); the revocation itself always stands. The cause of each machine is kept in the command log (`machine cli logs`); --verbose also shows it on stderr as [detail] lines and in each line, --json adds it too',
        ],
        examples: ['machine admin revoke laptop', 'machine admin revoke laptop --verbose'],
      },
      {
        name: 'rename',
        usage: 'rename <machine> <new-name>',
        text: 'rename a trusted machine without enrolling it again: re-issues its signed registration (same uuid and key, new name, serial + 1, same expiry), tells every machine',
        options: [
          '<machine>   name, alias, uuid or unique uuid prefix; this machine (the admin machine) too: it signs ONE new registration with no expiry that replaces the one each peer holds (this RENEWS its trust on every peer, the prompt says so), and keeps every pair secret',
          '<new-name>   lowercase letters, digits and hyphens, at most 32 (a typed name is normalised, and said); refused when another machine has it, when it only differs from one by hyphens, or when it is a network alias of another machine',
          'asks y/N, then the admin passphrase (typed once, never kept); the others are told directly when online, else through the relay inbox (no admin relay token: the offline ones are named with `machine admin resend`)',
          'when the machine already has that name, the documents of the last rename are sent again (the retry of a failed sending, nothing is signed again)',
          'policies, aliases and connection settings follow the machine through its uuid; references by the OLD name stop working',
        ],
        examples: ['machine admin rename macbook-pro-de-wadeck mac-m2', 'machine admin rename mac-m2 mac-m2'],
      },
      {
        name: 'alias',
        usage: 'alias set <alias> <machine> | rm <alias> | list | send',
        text: 'NETWORK aliases: labels signed by the admin and sent to every machine, so that `box` means the same machine everywhere (it points to the uuid and survives a rename)',
        options: [
          'set <alias> <machine>   asks y/N, then the admin passphrase (typed once, never kept); the others are told as for a rename',
          'rm <alias>   removes one and sends the new list',
          'list   the signed aliases (no passphrase, no relay)',
          'send   sends the stored list again to every trusted machine (the retry of a failed sending); signs nothing. A machine approved later receives the stored list with its approval',
          '<alias>   lowercase letters, digits and hyphens (a typed alias is normalised, and said); refused when it equals or only differs by hyphens or case from a machine name or another alias, and for an unknown or revoked machine; repoint with rm, then set',
          '<machine>   name, uuid or unique uuid prefix of a machine this one trusts (or this machine), never another alias',
          'command aliases (<@name> in an allowed command): machine admin cmd-alias --help (this group names MACHINES, not commands)',
        ],
        examples: ['machine admin alias set box thinkcentre', 'machine admin alias rm box', 'machine admin alias list', 'machine admin alias send'],
      },
      {
        name: 'allow',
        usage: 'allow <machine> [--actor <name>] [--shell cmd|ps|bash|sh] [--times <n> | --for <duration> | --until <date>] [--renew] [--stdin text|json --stdin-chars <families> [--stdin-max <n>k]] [--out <file>] [--list | --remove [--index <n>[,<n>...]]] -- <command...> | allow <machine> --prune-expired [--out <file>] | allow <machine> --max-entries <n> [--out <file>]',
        text: 'allow ONE command on a machine (signed policy): exact, or a typed template with <label:type> placeholders; list or withdraw what is allowed',
        options: [
          '--allow-msys-paths   sign a text that REALLY names the Git for Windows folder (C:/Program Files/Git/...); without it such a text is refused: Git Bash on Windows rewrites an argument "/Users/me/x" into that folder before machine starts (fix: MSYS_NO_PATHCONV=1 before the command, or a doubled leading slash)',
          'base of the change   for another machine the admin passphrase is asked FIRST (once: it signs the read of the policy and the policy), the policy that machine enforces NOW is read from it and verified, and the change is built on it; a machine that cannot be reached (it is woken first if a wake address is configured) or runs an older build is named, and you choose explicitly to sign on the last verified copy (it refuses the document if its policy moved: `machine admin policy refresh <machine>`, then sign again)',
          '--shell   the shell of the command, part of the entry (default: this machine platform when it is the target, else the default of that machine (machine peer connect --shell), else refused: never guessed; cmd or ps on Windows, sh or bash on Linux or macOS)',
          'template   fixed words and placeholders: <n:int(1,500)>, <j:name>, <t:duration(1,3600)>, <p:port>, <i:hexid(8)>, <u:uuid>, <s:enum(a|b)>; a flag value is --lines=<n:int(1,500)>; a value never starts with "-"',
          '--times <n>   at most n calls (1 to 10000); the counter is per entry, not per value',
          '--for <duration>   valid for 30m, 2h, 7d ... from now (at most 365d)',
          '--until <date>   valid until 2027-02-01 (end of that day, UTC) or 2027-02-01T18:00Z (at most 365 days away); permanent without --times, --for and --until',
          '--renew   replace an entry that is used up or expired even with the SAME limits, and start its counter again (the held request waiting for it then runs); other limits replace the old ones without it',
          '--stdin text|json   the command may receive a payload on its stdin (data: never its command line, environment or a log); json must parse as strict JSON (depth 32, no duplicate key, no __proto__, constructor or prototype key); makes the policy version 3',
          '--stdin-max <n>k   at most that size (default 64k, at most 512k, or a number of bytes)',
          '--stdin-chars <families>   the characters the payload may contain, a WHITELIST joined with + and mandatory: letters digits space punct | slash backslash dquote squote backquote semicolon ampersand pipe dollar lt gt at hash percent star plus equal tilde caret brace-open brace-close bracket-open bracket-close | json (implied by --stdin json) | utf8-text (any text; stands alone)',
          'stdin families   letters = Unicode letters and accents; digits 0-9; space = space and line feed; punct = . , : ! ? - _ ( ); utf8-text = ANY UTF-8 text (accents, punctuation, quotes, spaces, line feeds in strings) and safe only because the payload goes to stdin; NUL, tab, carriage return, other control characters and bidi controls are always refused',
          'stdin raw bytes   the daemon judges the RAW bytes: JSON unicode escapes inside strings (backslash-u sequences, for NUL or a bidi control) are NOT interpreted, the command that receives the payload decodes them and must validate its fields; zero-width and private-use characters are not refused by utf8-text',
          '--out <file>   write the signed policy to a file instead of sending it',
          '--list   show what is allowed on the machine, numbered (no command)',
          '--remove   withdraw the command (by its text, --shell narrows it) or --index <n>, the number shown by --list or `machine allowed`. For a machine known to hold restrictions, a removal by text is ONE signed increment sent WITHOUT reading the machine (every shell when --shell is absent; it needs no base version and reaches a sleeping machine); --index, --out and a text with <@alias> need the list, so they go as a whole policy built on a read (said). `machine admin policy ops <machine>` shows what became of it',
          '--prune-expired   sign the policy WITHOUT its expired entries and nothing else (no command; y/N and passphrase as for an allow); every allow already drops them before the 16 KiB size check and says how many',
          '--index <n>,<n>,...   with --remove: several entries leave in ONE signature, by the numbers --list shows',
          '--max-entries <n>   how many entries ONE list of the policy may hold: 501 to 1000 (default 500; 500 resets)',
          'max-entries   signs a whole policy at version 7: an older build refuses it by name and keeps its list',
          'max-entries   on such a build run `machine cli update`; the 64 KiB sealed policy stays the real limit',
        ],
        examples: [
          'machine admin allow laptop -- "ipconfig /all"',
          'machine admin allow laptop --shell sh --times 20 -- "orch logs <job:name> --tail <n:int(1,500)>"',
          'machine admin allow laptop --for 2h -- "journalctl -u <u:enum(ssh.service|machine.service)> --lines=<n:int(1,500)> --no-pager"',
          'machine admin allow laptop --shell sh --stdin json --stdin-max 64k --stdin-chars letters+digits+space+punct -- "task remote-call"',
          'machine admin allow laptop --stdin text --stdin-chars utf8-text -- "summarize"',
          'machine admin allow laptop --list',
          'machine admin allow laptop --remove --index 2',
          'machine admin allow laptop --prune-expired',
          'machine admin allow laptop --max-entries 800',
          'machine admin allow laptop --remove --index 176,175,31',
        ],
      },
      {
        name: 'policy',
        usage: 'policy refresh <machine>',
        text: 'read the policy a machine enforces NOW, from that machine, and keep it as the copy held here (what `machine allowed` shows). Use it when the copy fell behind (a change was refused as stale-base) or to check where a machine stands. Read-only on the machine',
        options: [
          '<machine>   name, alias, uuid or unique uuid prefix of a trusted machine; an unreachable machine is named with the next step BEFORE the passphrase (a wake address, if configured, is used first)',
          'what happens   the admin passphrase is asked once (it signs the read request only, never sent), the answer is verified (signature of the pinned admin key, machine, version), then it replaces the copy held here atomically',
          'what is kept   a copy that is replaced and was never confirmed installed, a pending document the machine does not hold, and a damaged copy are moved aside to `<uuid>.archived-*.json` in the policies folder, never deleted',
          'refused   a machine in policy mode local (`machine policy delegate` there gives the list back), a machine on an older build (`machine cli update` on it), a policy signed by another admin key, a machine restored from an older copy',
        ],
        examples: ['machine admin policy refresh laptop'],
      },
      {
        name: 'policy ops',
        usage: 'policy ops <machine> [--resend]',
        text: 'what became of the RESTRICTIONS signed here for a machine (`admin allow --remove`, `admin block` sent as signed increments): the state each one reached on the machine, with the cause and the fix',
        options: [
          '<machine>   name, alias, uuid or unique uuid prefix of a trusted machine',
          'what happens   the machine is asked with the unsigned op-status question (no passphrase, no read of its policy); the state is what the machine REPORTS, not verified, and never grants a right. A machine that cannot be reached still shows the list, with the state not known',
          'states   applied (in force), lifted (a later whole policy named it), waiting (not received yet), held (kept by the machine, the reason and the fix are shown), refused (final), expired (the window of 3 days passed: sign it again, a new restriction)',
          '--resend   send again the restrictions the machine does not hold (waiting or held, inside their window); one passphrase, only when something is sent; safe to repeat (the document id is the id of the restriction)',
          'when   a restriction goes as an increment only to a machine KNOWN to hold them (learned from op-status, a policy refresh or an acknowledged restriction); otherwise it goes as a whole policy built on a read, and the command says so',
        ],
        examples: ['machine admin policy ops laptop', 'machine admin policy ops laptop --resend'],
      },
      {
        name: 'policy reset',
        usage: 'policy reset <machine>',
        text: 'repair the restriction store of a machine that cannot read it (damaged file): signs ONE policy that replaces the store. It DROPS every restriction retained there without reading it, so it asks first',
        options: [
          '<machine>   name, alias, uuid or unique uuid prefix of a trusted machine; an unreachable machine is named BEFORE the passphrase',
          'what happens   the machine is asked (extended read, signed with the admin key) and issues a token bound to the damaged file; the reset policy carries the token on the reset base and is built on the last verified copy held here (empty when there is none, said), then y/N and the passphrase',
          'not repaired here   a store that is missing, rolled back or unreadable has no token: the cause of the machine is shown and nothing is signed (recovery is a whole policy on the floor version, not built in the CLI yet)',
          'afterwards   `machine admin policy ops <machine>` lists the restrictions signed here: sign again the ones you still want',
        ],
        examples: ['machine admin policy reset laptop'],
      },
      {
        name: 'allow-set',
        usage: 'allow-set <machine> <set-id> (--entries <numbers or ids> | --all-entries | --aliases <names>) [--aliases <names>] [--times <n> | --for <duration> | --until <date>] [--out <file>] | allow-set <machine> <set-id> --deny [--reason <text>]',
        text: 'decide a SET of commands that a caller asked for in one request (machine batch-allow): sign the entries you pick in ONE policy, or refuse the whole set; `machine requests <machine>` lists the sets',
        options: [
          '--allow-msys-paths   sign a text that REALLY names the Git for Windows folder (C:/Program Files/Git/...); without it such a text is refused: Git Bash on Windows rewrites an argument "/Users/me/x" into that folder before machine starts (fix: MSYS_NO_PATHCONV=1 before the command, or a doubled leading slash)',
          'base of the change   for another machine the admin passphrase is asked FIRST (once: it signs the read of the policy and the policy), the policy that machine enforces NOW is read from it and verified, and the change is built on it; a machine that cannot be reached (it is woken first if a wake address is configured) or runs an older build is named, and you choose explicitly to sign on the last verified copy (it refuses the document if its policy moved: `machine admin policy refresh <machine>`, then sign again)',
          '<set-id>   the first 8 or more characters of the id that `machine requests <machine>` prints; the machine is asked with a read-only request signed with the admin key (one passphrase)',
          '--entries <numbers or ids>   the entries to sign: numbers (1,3), ranges (2-4) or entry ids (flow-show), as listed; an entry that is already allowed, declined or refused cannot be picked',
          '--aliases <names>   the proposed command aliases to sign, by name (flow,sbx or <@flow>): an alias is allowable like a command, ALONE (no entry is signed, the set keeps waiting: allow its entries after the alias is in force) or together with --entries/--all-entries. An alias that a picked entry uses is signed anyway (an entry never comes before its alias); one the policy already defines is not listed',
          '--all-entries   every entry that can be signed (new, renewed, or allowed for another shell or with another stdin rule); no per-entry review: read the table first with `machine requests <machine>`',
          '--times <n> | --for <duration> | --until <date>   the lifetime of EVERY picked entry; without it each entry uses the lifetime hint of the caller (said as asked by the caller, not decided by you); an entry with no hint and no flag is refused (--for permanent says explicitly that it never expires)',
          '--out <file>   also write the signed policy to a file (`machine admin resend --policy <file>` sends it again)',
          '--deny   refuse the whole set: no signature, no passphrase; the machine must list this one as a notice recipient (`machine admin notify-to`); the caller reads denied and the reason, and `machine batch-allow --wait` exits 5',
          '--reason <text>   with --deny: the words the caller reads (printable ASCII, at most 200 characters)',
          'what happens   the table, the policy difference (adds, already allowed, renews, declines), the size of the sealed policy (refused before the passphrase when over the cap), y/N, then the passphrase; the signed policy is delivered like `machine admin allow`; the entries you did not pick are then marked declined on the machine (it must list this one as a notice recipient: a failure to mark is said, the policy stays signed)',
          'a set grants nothing   only the signed policy adds an entry (hard rule 4): the text is parsed here, never taken from a field the target computed',
          'proposed aliases   a set may propose command alias definitions; each is shown in full with the entries that use it. Picking an entry that uses one signs its definition in the SAME policy (table = current + those definitions, sorted); a definition no picked entry uses is added only when you name it in --aliases; a name defined meanwhile with another text refuses the entry (change it with cmd-alias set)',
        ],
        examples: ['machine requests laptop', 'machine admin allow-set laptop 0a4e28ba --entries 1,3', 'machine admin allow-set laptop 0a4e28ba --all-entries --for 7d', 'machine admin allow-set laptop 0a4e28ba --aliases flow', 'machine admin allow-set laptop 0a4e28ba --deny --reason "not on this machine"'],
      },
      {
        name: 'allow-set-all',
        usage: 'allow-set-all [--manifest <file|->] [--machines <a,b,...>] [--alias-defs <file|->] [--replace-alias <name>]... [--drop-alias <name>]... [--message-right <topic>:<origin>:<receiver>]... [--times <n> | --for <duration> | --until <date>] [--check]',
        text: 'allow the commands of a tool manifest (batch-allow manifest v1) on SEVERAL machines: ONE passphrase, ONE review that names every machine and every entry that changes on it, then one policy per machine, each signed on its own base and sent like `admin allow-set` does',
        options: [
          '--manifest <file|->   the JSON a tool prints (`<tool> remote manifest | machine admin allow-set-all --manifest -`); the entries and aliases go to the default list and the alias table of EACH machine',
          '--machines <a,b,...>   the machines to allow on; default: this machine and every trusted machine, all named on the review',
          '--times <n> | --for <duration> | --until <date>   the lifetime of EVERY entry; without it each entry uses the hint of the tool; an entry with neither is refused (--for permanent says explicitly that it never expires)',
          '--check   validate the manifest and show the plan from the copies held here: no passphrase, no connection, nothing signed or sent',
          'skipped   a machine in mode local (decide the manifest ON it: `machine batch-allow <machine> --manifest <file>` then `machine policy allow-set`), or that cannot be read (start it, then run again with --machines), is listed with its fix and never signed on a guess; the exit code is 1',
          'own list   a machine that holds an own list for some peer applies the entries to the default list only: that peer is named as NOT affected (allow it with `machine policy allow --peer` there)',
          'result   one line per machine: installed, queued (signed, applies when the machine is online), already allowed, skipped or failed with cause and fix; exit 0 only when none is skipped or failed',
          '--alias-defs <file|->   JSON { "<machine>": [ { "name": "flow", "text": "<path on that machine>" } ] }: the entries are the same everywhere, each machine gets ITS definitions (they replace the manifest aliases; same rules as `admin cmd-alias set`, shown in full on the review). A machine that uses an alias with no definition is skipped before the passphrase; a name that is not a trusted machine is an error',
          '--replace-alias <name>   (repeatable) the definition of that alias (manifest or --alias-defs) REPLACES the text already signed on every machine that has it, in the same policy and with the same passphrase. Every entry that uses it then runs the new text (it widens): the review shows, per machine, old and new text in full and every such entry before and after, like `admin cmd-alias set`. Without the flag a changed text stays refused; a name no machine defines is an error',
          '--drop-alias <name>   (repeatable) removes that alias AND every entry that uses it (default and own lists) on every machine that has it, all listed on the review. An alias used by a block is refused (remove the block first); a manifest whose entries use the alias contradicts the flag and skips that machine; a name no machine defines is an error',
          '--message-right <topic>:<origin>:<receiver>   (repeatable) ADDS that right to the network-wide message-rights document (e.g. flow-request:yoga6:mac-m2), signed with the SAME passphrase as the policies and sent to the machines like `admin message-rights allow`. The review lists each right (new or already present) after the policies. It is built on the signed document held here (verified first: a document that does not verify stops the command before the passphrase) and keeps every existing right. Without --manifest only the rights are signed (--machines, --alias-defs, --replace-alias, --drop-alias and the lifetime flags are then refused). Removing a right stays `admin message-rights remove`. If one of the two signings fails, the command says what was signed and the command that finishes',
          'per OS   without --alias-defs the manifest alias table is the same text for every machine; the manifest has no per-OS field',
        ],
        examples: ['machine admin allow-set-all --manifest manifest.json --check', 'machine admin allow-set-all --manifest manifest.json --machines laptop,server --for 30d', 'machine admin allow-set-all --manifest manifest.json --alias-defs defs.json --replace-alias flow --check', 'machine admin allow-set-all --manifest manifest.json --drop-alias old-tool --check', 'machine admin allow-set-all --manifest manifest.json --message-right flow-request:yoga6:mac-m2 --message-right flow-result:mac-m2:yoga6 --check'],
      },
      {
        name: 'block',
        usage: 'block <machine> [--shell cmd|ps|bash|sh] [--reason <text>] [--out <file>] [--remove [--index <n>]] -- <command...>',
        text: 'BLOCK one command on a machine (signed policy): a request that matches is refused at once, never held, whatever the allow lists say; exact, or a typed template; withdraw a block with --remove',
        options: [
          '--allow-msys-paths   sign a text that REALLY names the Git for Windows folder (C:/Program Files/Git/...); without it such a text is refused: Git Bash on Windows rewrites an argument "/Users/me/x" into that folder before machine starts (fix: MSYS_NO_PATHCONV=1 before the command, or a doubled leading slash)',
          'base of the change   for another machine the admin passphrase is asked FIRST (once: it signs the read of the policy and the policy), the policy that machine enforces NOW is read from it and verified, and the change is built on it; a machine that cannot be reached (it is woken first if a wake address is configured) or runs an older build is named, and you choose explicitly to sign on the last verified copy (it refuses the document if its policy moved: `machine admin policy refresh <machine>`, then sign again)',
          '--shell   the shell of the command, part of the entry (default: as for allow, never guessed for another machine); a block is per shell: the same text under another shell stays allowed (the review names it)',
          'template   the same <label:type> placeholders as `admin allow`; a typed block matches only the values its types accept, a value outside them is NOT blocked. Prefer ONE typed block to several exact ones: the signed document holds 16 KiB and at most 50 blocks',
          '--reason <text>   why (printable ASCII, 1 to 120 characters, no secret): the caller who is refused and the audit log of the machine read it',
          '--out <file>   write the signed policy to a file instead of sending it (a whole policy, never an increment)',
          'increment   for a machine known to hold restrictions, a block is ONE signed increment sent WITHOUT reading the machine (it reaches a sleeping machine); --reason, --out and a text with <@alias> go as a whole policy built on a read, said. `machine admin policy ops <machine>` shows what became of it',
          '--remove   withdraw a block by its text (--shell narrows it) or --index <n>, the number `machine admin allow <machine> --list` shows under "Blocked". Removing WIDENS what the machine can run: it needs your signature like every change that widens',
          'review   before the passphrase: the difference, the allow entries the block now refuses, the same text allowed under another shell, the size of the signed document (a warning from 80 percent of 16 KiB)',
          'a block has no --times, --for, --until (an expiring block would be lifted by the clock without your signature), no --stdin and no --peer (it applies to every peer)',
          'effect   the policy becomes version 4: a machine on a build older than the deny list refuses it and keeps its previous list (the block is NOT in force there): run `machine cli update` on it. It is in force only once the machine has applied the version',
        ],
        examples: ['machine admin block laptop --shell sh --reason "never from an agent" -- "systemctl reboot"', 'machine admin block laptop --shell sh -- "kill <p:int(1,99999)>"', 'machine admin block laptop --remove --index 1'],
      },
      {
        name: 'cmd-alias',
        usage: 'cmd-alias set <machine> <name> "<text>" | rm <machine> <name> | list <machine> [--out <file>]',
        text: 'COMMAND aliases (signed policy): a fixed text per machine that an allowed command names as <@name>, so that you sign `<@flow> show <id:name>` instead of the full path of every tool. The machine only substitutes the signed text: it keeps no folder list, no PATH, no program table',
        options: [
          'base of the change   for another machine the admin passphrase is asked FIRST (once: it signs the read of the policy and the policy), the policy that machine enforces NOW is read from it and verified, and the change is built on it; a machine that cannot be reached (it is woken first if a wake address is configured) or runs an older build is named, and you choose explicitly to sign on the last verified copy (it refuses the document if its policy moved: `machine admin policy refresh <machine>`, then sign again)',
          'set <machine> <name> "<text>"   defines or CHANGES one. The text is ONE quoted argument, taken verbatim (printable ASCII, single spaces, 1 to 512 characters, no <@ and no <label:type>). The name is lower case letters, digits, _ and - (32 at most), at most 32 aliases per machine',
          'rm <machine> <name>   removes an alias nothing uses (refused while an entry names it: the refusal lists the entries and the exact --remove lines)',
          'list <machine>   the definitions in full and how many entries use each (no passphrase, nothing sent)',
          'use   machine admin allow <machine> -- \'<@flow> show <id:name>\'  (quote it: < and > are redirections for your shell). A request may also say <@flow> show x: it is compared, as the entries are, after expansion',
          'review   before the passphrase, every change shows the old text, the new text in FULL, and EVERY entry (default list, own lists, blocks) that uses the alias with its full line before and after; a changed alias WIDENS what those entries run and needs your signature',
          'rules   an alias is a whole word <@name> (never glued to a flag, a path or a quote); <@name:...> is reserved and refused; an alias never holds another alias; an unknown alias is refused at once and never held',
          'effect   the policy becomes version 5: a machine on a build older than command aliases refuses the whole document and keeps its previous list: run `machine cli update` on it first. An allow-set manifest (machine batch-allow) MAY carry <@name> in an entry text: the target expands it with ITS signed table and refuses an unknown alias at once (nothing stored), machine admin allow-set shows each entry in alias form AND in full, and signs it in alias form in the SAME policy that holds the table; a manifest can PROPOSE a definition for a NEW name (never change an existing one: that is refused, use cmd-alias set), signed with the entries that use it in the same policy. `machine batch-allow <machine> --manifest <file> --status` asks the target and prints `expands to:` under each alias entry (it creates nothing); --check is offline and cannot',
        ],
        examples: ['machine admin cmd-alias set thinkcentre flow "/home/me/.nvm/versions/node/v24.22.2/bin/node /home/me/.nvm/versions/node/v24.22.2/bin/flow"', 'machine admin cmd-alias set thinkcentre sbx "/home/me/.local/bin/sbx"', 'machine admin allow thinkcentre --shell sh -- \'<@flow> show <id:name>\'', 'machine admin cmd-alias list thinkcentre'],
      },
      {
        name: 'actor',
        usage: 'actor set <machine> <name> -- <program> [args] | rm <machine> <name> | list <machine> [--out <file>] | test-setup <machine>... [--remove]',
        text: 'actors of a machine (signed policy): a name and the program that receives the messages sent to it. The program runs on that machine, without a shell',
        options: [
          'set <machine> <name> -- <program> [args]   defines or CHANGES one; the start command is everything after "--" (printable ASCII)',
          'rm <machine> <name>   removes one: the messages waiting for it stay blocked until it is defined again',
          'list <machine>   the definitions (no passphrase, nothing sent)',
          'test-setup <machine>...   the test actor built into machine ("machine-test", writes nothing) and ONE message "test message" on several machines: one passphrase, one review, one question; a policy signed earlier and still pending is kept in the new one',
          'test-setup <machine>... --remove   takes both away',
          'then   machine admin allow <machine> --actor <name> -- <message> allows a message; machine distribute --actor <name> -- <message> sends it',
          'settings   attempts, deadline and keep-alive are unsigned, per machine, in actor-settings.json of its config folder',
        ],
        examples: ['machine admin actor set thinkcentre task -- /usr/bin/node /opt/task/actor.js', 'machine admin allow thinkcentre --shell sh --actor task -- "task close T-1"', 'machine admin actor list thinkcentre'],
      },
      {
        name: 'resend',
        usage: 'resend <machine|uuid> | resend --policy <signed.json>',
        text: 'send again what an approval, a revocation or a signed policy sends (safe to repeat)',
        options: ['<machine|uuid>   a trusted machine, or the uuid of a machine revoked here', '--policy <file>   a policy signed earlier (admin sign-policy --out)'],
        examples: ['machine admin resend laptop', 'machine admin resend --policy policy-laptop.json'],
      },
      {
        name: 'notify-to',
        usage: 'notify-to <machine>... | --list',
        text: 'choose the machines that receive the notices of held requests: signs the list (admin passphrase, typed, never sent) and sends it to every trusted machine. Needed because a machine that is not on the list cannot read the requests of its peers without the admin key (the Requests page chip says "Needs admin key"). The list REPLACES the previous one: name every machine that must stay on it. This machine may name itself. Information only: it grants no right',
        options: ['<machine>...   name, alias, uuid or unique uuid prefix of a trusted machine, or this machine by its name', '--list   show the current recipients and who holds the list (no passphrase, no signature)'],
        examples: ['machine admin notify-to yoga6 midgard2', 'machine admin notify-to --list'],
      },
      {
        name: 'message-rights',
        usage: 'message-rights --list | allow <topic> <origin> <receiver> | remove <topic> <origin> <receiver> | set --file <manifest.json>',
        text: 'sign who may send which topic of application messages to which machine (admin passphrase, typed, never sent). A message never grants a right: only this signature does. There is no quorum number to set: the ordered log decides with the strict majority of the awake machines. Every change is then sent to the other machines (directly, else through the relay) and a machine not told is named with the command to run (machine admin resend <machine>)',
        options: ['allow|remove   <topic> (lower case letters, digits, . _ -), <origin> the sender and <receiver> the machine that accepts: name, alias, uuid or unique prefix of a trusted machine, or this machine by its name', 'set --file <json>   the COMPLETE target manifest { "rights": [ { "from": "yoga6", "to": "mac-m2", "topic": "task" } ] }: replaces every right in one signature (a file that still has a "k" key is refused: remove it) (an empty rights list removes all); the diff is shown before signing', '--list   show the manifest (no passphrase, no signature)'],
        examples: ['machine admin message-rights set --file manifest.json', 'machine admin message-rights allow task yoga6 mac-m2', 'machine admin message-rights --list'],
      },
      {
        name: 'share-key',
        usage: 'share-key --to <machine>[,<machine>...] [--resend]',
        text: 'send the ENCRYPTED admin key to machines already enrolled, so that any of them can approve, allow and invite (a new machine gets it with its approval)',
        options: [
          '--to <machines>   every machine that receives a copy, named: name, alias, uuid or unique uuid prefix, separated by commas. There is no --all and nothing is sent unnamed',
          'asks y/N for EACH machine (naming it), then the admin passphrase once (typed, signs the documents, never sent)',
          'the copy is the file of this machine as it is: it needs at least 2400000 KDF iterations and a passphrase of at least 20 characters (`machine admin key reencrypt` first), because a copy keeps the cost it has when it leaves',
          'the receiving machine keeps it PENDING: its owner runs `machine admin key accept` (or with the code that `share-key` prints); nothing is stored before',
          '--resend   send again to a machine that is recorded as holding a copy (rejected, lost, reinstalled); without it that machine is refused',
          'a machine reachable directly gets the copy without the relay inbox; with no admin relay token a machine that cannot be reached is named, NOT recorded as holding a copy, and gets it with the same command later',
        ],
        examples: ['machine admin share-key --to thinkcentre,mac-m2', 'machine admin share-key --to laptop --resend'],
      },
      {
        name: 'key',
        usage: 'key [list] | accept [<code>] | reject [<code>] | reencrypt | measure',
        text: 'the encrypted admin key of this machine: the copies other machines sent, and the preparation of the file before it is sent',
        options: [
          'list   (default) the copies that wait for a decision, and whether this machine holds the file (no passphrase)',
          'accept [<code>]   with no code: the only waiting copy, or a numbered list to pick from; shows who sent it and when, asks y/N, offers to test the passphrase (a wrong one keeps the copy pending), then writes the file; never overwrites a file that is already here',
          'reject [<code>]   with no code: the only waiting copy (y/N), or a numbered list to pick from; with a code it acts at once; removes a waiting copy; nothing is stored and the key file is never touched',
          'reencrypt   the same key under a NEW passphrase of at least 20 characters and the shared iteration count (asks the current passphrase and the new one twice); run it before the first `share-key`',
          'measure   times ONE unlock of the file on this machine and prints it with the estimate at the shared iteration count (one derivation, no loop); the final iteration count is chosen from this',
          '<code>   the code `machine admin key` shows (letters and digits; 4 or more characters are enough when unique; the long id of an older version is accepted too)',
        ],
        examples: ['machine admin key', 'machine admin key accept', 'machine admin key accept k3j5h2ab7q', 'machine admin key reject', 'machine admin key reencrypt', 'machine admin key measure'],
      },
      {
        name: 'forget-relay-record',
        usage: 'forget-relay-record <machine|uuid>',
        text: 'remove a machine record, token binding and inbox from the relay (makes room under the limit)',
        options: ['<machine|uuid>   the machine to forget (y/N, needs the admin relay token, no passphrase; a relay-only command: with no relay there is nothing to forget, use `machine admin revoke`)'],
        examples: ['machine admin forget-relay-record old-laptop'],
      },
      {
        name: 'pin',
        usage: 'pin <admin.json>',
        text: 'trust the admin key of another machine (file mode, no relay)',
        options: ['<admin.json>   the public admin key file'],
        examples: ['machine admin pin admin.json'],
      },
      {
        name: 'register',
        usage: 'register <info.json> --out <bundle.json> [--days <n>] [--secret-from <bundle.json>]',
        text: 'sign the registration of a machine (file mode, no relay); the bundle holds a secret',
        options: ['<info.json>   written by `machine peer info` on the other machine', '--out <file>   the bundle to write (required, never printed)', '--days <n>   limit the registration to n days, 1 to 3650 (default: no expiry, until you revoke it)', '--secret-from <bundle.json>   reuse the pair secret of another bundle'],
        examples: ['machine admin register laptop-info.json --out laptop-bundle.json'],
      },
      {
        name: 'sign-policy',
        usage: 'sign-policy <draft.json> [--out <file>]',
        text: 'sign a policy draft after showing it; sent to its target machine when an admin token exists',
        options: ['<draft.json>   the policy draft', '--out <file>   write the signed policy to a file (default: stdout)', '--no-distribute   sign for a file only: the target is NOT told (said in the output, exit 0); without it the target gets it directly when online; with no admin relay token an offline target is named (exit 0) with `machine admin resend --policy <file>`'],
        examples: ['machine admin sign-policy draft.json --out signed.json'],
      },
    ],
    examples: ['machine admin', 'machine admin approve', 'machine admin allow laptop -- "ipconfig /all"'],
  },
  {
    name: 'peer',
    summary: 'the other machines: trust them, tell how to reach and wake them',
    bare: 'shows the peers this machine knows, like `machine list`',
    subs: [
      {
        name: 'info',
        usage: 'info [--out <file>]',
        text: 'print this machine public identity, to give to the admin (file mode)',
        options: ['--out <file>   write it to a file (--force to overwrite)'],
        examples: ['machine peer info --out my-info.json'],
      },
      {
        name: 'import',
        usage: 'import <bundle.json>',
        text: 'trust a peer from an admin-signed bundle (file mode)',
        options: ['<bundle.json>   written by `machine admin register`'],
        examples: ['machine peer import laptop-bundle.json'],
      },
      {
        name: 'connect',
        usage: 'connect <machine> [--network <name>] [--shell cmd|ps|bash|sh | --no-shell] [--address <host:port>]... [--type direct|ping-if-not-reachable-magic-packet] [--wake-mac <mac>] [--show | --remove]',
        text: 'how THIS machine reaches a peer: pinned addresses, Wake-on-LAN (stored locally, no secret)',
        options: [
          '--shell cmd|ps|bash|sh   default shell of `machine run <machine>` here (used when run has no --shell, else the platform of this machine); --no-shell forgets it',
          '--address <host:port>   pin an address (repeatable, up to 8); wins over the relay record',
          '--network <name>   act on the connections file of that network (connections-<name>.json, created by a write) instead of the active one; see `machine help network`',
          '--wake-mac <aa:bb:cc:dd:ee:ff>   the MAC to wake (typed by you, never taken from the relay)',
          '--wake-broadcast <ipv4>, --wake-probe <s>, --wake-wait <s>, --wake-max-unicast <n>, --wake-max-broadcast <n>, --wake-connect-timeout <ms>, --wake-settle <s>, --wake-hedge <ms>   wake tuning (see `machine --help`)',
          '--show   the effective values; --remove   forget the settings of that peer',
        ],
        examples: ['machine peer connect laptop --shell sh', 'machine peer connect laptop --address 192.168.1.20:47921 --wake-mac aa:bb:cc:dd:ee:ff', 'machine peer connect laptop --show'],
      },
      {
        name: 'forget-record',
        usage: 'forget-record <peer>',
        text: 'forget the highest address record seen for ONE peer (only after it was reinstalled)',
        options: ['<peer>   name, alias, uuid or prefix (y/N)'],
        examples: ['machine peer forget-record laptop'],
      },
    ],
    examples: ['machine peer', 'machine peer connect laptop --address 192.168.1.20:47921'],
  },
  {
    name: 'startup',
    summary: 'start the daemon at login through an orch startup job named "machine"',
    bare: 'shows the status of the startup job (the same as `machine startup status`)',
    subs: [
      { name: 'status', usage: 'status', text: 'does the job exist, its command, the form registered, is it up to date, does the daemon run (exit 0 either way)', examples: ['machine startup status', 'machine startup status --json'] },
      {
        name: 'enable',
        usage: 'enable [--no-start]',
        text: 'create or refresh the job (run it again after moving machine) and start the daemon now when it is not running (a startup job alone only starts at the next login of orch; a running daemon is left alone); never runs `orch install`',
        options: ['--no-start   register the job without starting the daemon now'],
        examples: ['machine startup enable', 'machine startup enable --no-start'],
      },
      { name: 'disable', usage: 'disable', text: 'end the running daemon and remove the job', examples: ['machine startup disable'] },
    ],
    examples: ['machine startup', 'machine startup enable'],
  },
  {
    name: 'discovery',
    summary: 'LAN discovery: machines find each other without typing an ip:port',
    bare: 'shows the mode, the interfaces used and skipped, and the state of the daemon (the same as `machine discovery view`)',
    subs: [
      { name: 'view', usage: 'view [--json]', text: 'mode (auto, on, off), active and skipped interfaces with the reason, the status line of the running daemon', examples: ['machine discovery', 'machine discovery view --json'] },
      { name: 'enable', usage: 'enable [--json]', text: 'turn discovery on whatever the network category, print the interfaces used and skipped and the firewall note of this OS (no rule is created, no question is asked)', examples: ['machine discovery enable'] },
      { name: 'disable', usage: 'disable [--json]', text: 'turn discovery off whatever the network, even during `machine admin invite`; the daemon closes its UDP socket within 2 seconds', examples: ['machine discovery disable'] },
      { name: 'scan', usage: 'scan [--json]', text: 'send one scan on every eligible interface and list the machines that answer (name, address, key fingerprint as announced) and the enrolled peers that did not', examples: ['machine discovery scan', 'machine discovery scan --json'] },
    ],
    examples: ['machine discovery', 'machine discovery enable', 'machine discovery scan'],
  },
  {
    name: 'cli',
    summary: 'this installation: version, update, logs',
    bare: 'shows the installed and the latest published version (the same as `machine cli version`)',
    subs: [
      { name: 'version', usage: 'version', text: 'installed version and the latest published one', examples: ['machine cli version'] },
      { name: 'update', usage: 'update [--force]', text: 'install the latest published version now, refresh the startup job, restart the daemon', options: ['--force   passed to the updater'], examples: ['machine cli update'] },
      { name: 'rollback', usage: 'rollback', text: 'reinstall the version that preceded the last update', examples: ['machine cli rollback'] },
      { name: 'self-check', usage: 'self-check [--quiet]', text: 'check the install (version, Node, platform package, writable folders); exit 1 when a check fails', options: ['--quiet   show only the failed checks'], examples: ['machine cli self-check', 'machine cli self-check --quiet'] },
      { name: 'logs', usage: 'logs [--follow | -f]', text: 'the updater and daemon log of today', options: ['--follow, -f   keep printing new lines'], examples: ['machine cli logs', 'machine cli logs -f'] },
      { name: 'post-update', usage: 'post-update', text: 'run by the updater after an update: refresh the startup job, restart an older daemon', examples: ['machine cli post-update'] },
      { name: 'register', usage: 'register [--force-register]', text: 'offer the admin page module to app-core now (the daemon does it at each start)', options: ['--force-register   register even when the config dir is under the OS temporary folder'], examples: ['machine cli register'] },
    ],
    examples: ['machine cli', 'machine cli update', 'machine cli logs -f'],
  },
  {
    name: 'policy',
    summary: 'the policy of THIS machine (what peers may run here)',
    bare: 'prints this help. What is waiting for your approval: `machine requests --full` (it prints the allow command of each); `machine policy allow --list` shows what is allowed here, `machine status` the policy version and mode',
    subs: [
      { name: 'install', usage: 'install <signed.json>', text: 'install a policy for this machine (file mode): signed by the admin in mode admin, by the local policy key in mode local', options: ['<signed.json>   written by `machine admin sign-policy --out` or `machine admin allow --out`'], examples: ['machine policy install signed.json'] },
      {
        name: 'allow',
        usage: 'allow [--actor <name>] [--shell <s>] [--peer <machine>] [--times <n> | --for <duration> | --until <date>] [--renew] [--stdin text|json --stdin-chars <families> [--stdin-max <n>k]] -- <command> | allow --remove (-- <command> | --index <n>) | allow --list',
        text: 'mode local: allow ONE command (exact, or a typed template with <label:type> placeholders, see `machine admin allow --help`) on THIS machine (signed with the local policy key, asks the local passphrase), withdraw it, or list what is allowed (read-only, any mode). What is waiting for your approval: `machine requests --full` (it prints the allow command of each); `machine policy allow` alone shows that list',
        options: [
          '--allow-msys-paths   sign a text that REALLY names the Git for Windows folder (C:/Program Files/Git/...); without it such a text is refused: Git Bash on Windows rewrites an argument "/Users/me/x" into that folder before machine starts (fix: MSYS_NO_PATHCONV=1 before the command, or a doubled leading slash)',
          '--shell   the shell of the command (default: this machine platform, said)',
          '--peer <machine>   edit the own list of that registered peer (it then replaces the default list for that peer; a new list copies only the PERMANENT default entries and names the ones left out)',
          '--times <n> | --for <duration> | --until <date>   limit the entry (permanent by default); allowing it again with other limits replaces them',
          '--renew   replace an entry that is used up or expired even with the SAME limits, and start its counter again',
          '--stdin text|json, --stdin-max <n>k, --stdin-chars <families>   the input the command may receive on its stdin: the same families as `machine admin allow --help` (letters digits space punct, explicit characters, json, utf8-text = any text)',
          '--remove   withdraw the command, or --index <n> (the number shown by --list)',
          '--list   show what is allowed here, numbered, with the calls left (no passphrase)',
        ],
        examples: ['machine policy allow -- "ipconfig /all"', 'machine policy allow --peer desktop --shell ps --for 1h -- "Get-Date"', 'machine policy allow --list', 'machine policy allow --remove --index 3'],
      },
      {
        name: 'allow-set',
        usage: 'allow-set <set-id> (--entries <numbers or ids> | --all-entries | --aliases <names>) [--aliases <names>] [--times <n> | --for <duration> | --until <date>]',
        text: 'mode local: decide ON THIS MACHINE a SET of commands that a caller asked for (machine batch-allow): ONE review screen (every entry in full), ONE local passphrase, ONE policy signed with the local policy key; `machine requests` lists the sets',
        options: [
          '--allow-msys-paths   sign a text that REALLY names the Git for Windows folder (C:/Program Files/Git/...); without it such a text is refused: Git Bash on Windows rewrites an argument "/Users/me/x" into that folder before machine starts (fix: MSYS_NO_PATHCONV=1 before the command, or a doubled leading slash)',
          '<set-id>   the first 8 or more characters of the id that `machine requests` prints',
          '--entries <numbers or ids>   the entries to sign: numbers (1,3), ranges (2-4) or entry ids, as listed; an entry that is already allowed, declined or refused cannot be picked; the entries you do not pick are marked declined (the caller reads them declined)',
          '--all-entries   every entry that can be signed; no per-entry review: read the table first with `machine requests`',
          '--aliases <names>   the proposed command aliases to sign, by name, alone or with the entries (same rules as `machine admin allow-set --help`)',
          '--times <n> | --for <duration> | --until <date>   the lifetime of EVERY picked entry; without it each entry uses the lifetime hint of the caller (said as asked by the caller); an entry with no hint and no flag is refused (--for permanent says explicitly that it never expires)',
          'what happens   the set and the policy difference, the size check, the unsafe-entry warnings, y/N, then the local passphrase, then the policy is installed here; a set grants nothing by itself (hard rule 4: only the policy signed with the local key does)',
          'mode admin   refused with the fix: the owner decides on the admin machine (`machine admin allow-set <this machine> <set-id> ...`); `machine policy local enable` takes the list over',
          'the Requests page cannot do it yet: browser signing with the local key is not built',
        ],
        examples: ['machine requests', 'machine policy allow-set 0a4e28ba --entries 1,3 --for 7d', 'machine policy allow-set 0a4e28ba --all-entries --for 1h'],
      },
      {
        name: 'deny-set',
        usage: 'deny-set <set-id> [--reason <text>]',
        text: 'mode local: refuse the whole SET on this machine: no signature, no passphrase (it only restricts); the caller reads denied and the reason, and `machine batch-allow --wait` exits 5',
        options: ['<set-id>   the first 8 or more characters of the id that `machine requests` prints', '--reason <text>   the words the caller reads (printable ASCII, at most 200 characters)'],
        examples: ['machine policy deny-set 0a4e28ba', 'machine policy deny-set 0a4e28ba --reason "not on this machine"'],
      },
      {
        name: 'block',
        usage: 'block [--shell <s>] [--reason <text>] [--remove [--index <n>]] -- <command>',
        text: 'mode local: BLOCK one command on THIS machine (signed with the local policy key, asks the local passphrase every time): a request that matches is refused at once, never held, whatever the allow list says',
        options: [
          '--allow-msys-paths   sign a text that REALLY names the Git for Windows folder (C:/Program Files/Git/...); without it such a text is refused: Git Bash on Windows rewrites an argument "/Users/me/x" into that folder before machine starts (fix: MSYS_NO_PATHCONV=1 before the command, or a doubled leading slash)',
          '--shell   the shell of the command (default: this machine platform, said); a block is per shell',
          '--reason <text>   why (printable ASCII, 1 to 120 characters): the caller who is refused and the audit log read it',
          '--remove   withdraw a block by its text (--shell narrows it) or --index <n>, the number `machine policy allow --list` shows under "Blocked"; it WIDENS what runs here and asks the passphrase',
          'template   the same typed <label:type> placeholders as `machine admin allow --help`: a value outside the types is NOT blocked',
          'a block has no --times, --for, --until, no --stdin and no --peer (machine-wide); mode delegate: use `machine admin block <this machine>` on the admin machine',
        ],
        examples: ['machine policy block --shell sh --reason "never from an agent" -- "systemctl reboot"', 'machine policy block --remove --index 1'],
      },
      {
        name: 'cmd-alias',
        usage: 'cmd-alias set <name> "<text>" | rm <name> | list',
        text: 'mode local: COMMAND aliases of THIS machine (<@name> in an allowed command), signed with the local policy key, the approval shows every entry that uses the alias; the same rules as machine admin cmd-alias --help',
        options: [
          'set <name> "<text>"   defines or CHANGES one (the text is ONE quoted argument). A changed alias WIDENS what its entries run: asks the local passphrase',
          'rm <name>   removes an alias nothing uses (refused while an entry names it)',
          'list   the definitions in full and their use count',
          'mode delegate: use `machine admin cmd-alias set <this machine> ...` on the admin machine',
        ],
        examples: ['machine policy cmd-alias set flow "/usr/bin/node /opt/flow/bin/flow"', 'machine policy allow --shell sh -- \'<@flow> status\'', 'machine policy cmd-alias list'],
      },
      {
        name: 'actor',
        usage: 'actor set <name> -- <program> [args] | rm <name> | list',
        text: 'mode local: the actors of THIS machine (a name and the program that receives its messages), signed with the local policy key; the same rules as machine admin actor --help',
        options: ['set <name> -- <program> [args]   defines or CHANGES one: asks the local passphrase', 'rm <name>   removes one', 'list   the definitions (read-only, any mode)', 'mode delegate: use `machine admin actor set <this machine> ...` on the admin machine'],
        examples: ['machine policy actor set task -- /usr/bin/node /opt/task/actor.js', 'machine policy actor list'],
      },
      {
        name: 'local',
        usage: 'local [enable [--hint <text>]]',
        text: 'who manages the allow list of this machine: bare shows the mode; enable makes THIS machine manage its own list with its own policy key and a local passphrase (admin-signed policies are then refused, the list starts EMPTY)',
        options: ['enable   create the local policy key (passphrase typed twice, optional hint) and switch to mode local', '--hint <text>   the passphrase hint, no question'],
        examples: ['machine policy local', 'machine policy local enable'],
      },
      { name: 'delegate', usage: 'delegate', text: 'mode local: give the allow list back to the admin (asks the local passphrase). The list becomes EMPTY until the admin signs one; the local key is archived', examples: ['machine policy delegate'] },
    ],
    examples: ['machine policy local enable', 'machine policy allow -- "ipconfig /all"', 'machine policy allow --list', 'machine policy delegate', 'machine policy install signed.json'],
  },
  {
    name: 'install',
    summary: 'set up an item on THIS machine (a local command: run it in a terminal here, never remotely)',
    bare: 'lists what can be installed, with its platforms and its STATE on this machine (not installed, installed up to date, outdated, partial, foreign, unsupported here); read-only, never asks a password',
    subs: [
      {
        name: 'status',
        usage: 'status [--json]',
        text: 'the same list as `machine install`, spelled out: every item with its state on this machine and the command that moves it forward. Read-only; it runs no command that changes anything and asks no password (it asks sudo -n, which never prompts, whether the rule is there)',
        options: ['--json   one document: platform and installables[{id, state, supportedHere, files[{path, state}], missing, nextSteps}]'],
        examples: ['machine install status', 'machine install status --json'],
      },
      {
        name: 'suspend',
        usage: 'suspend [--dry-run | --check | --refresh | --remove] [--yes] [--json]',
        text: 'Linux only: let `machine run` suspend this machine. Installs two root-owned files through sudo (your own password, typed to sudo itself): the script /usr/local/bin/machine-suspend and the sudoers rule /etc/sudoers.d/machine-suspend, which lets your user run `systemctl suspend` (this one command) without a password. Prints every file and command, then runs them (no question: the sudo password is the confirmation, Ctrl-C stops before any step)',
        options: [
          '--dry-run   print the plan (files, commands) and change nothing, not even by running sudo; needs no terminal',
          '--check   the status of this item: installed / not installed / outdated (this build ships another content) / partial (names the missing part) / foreign (a file machine did not write, never touched), without changing anything and without a password; exit 0 only when installed and up to date, 1 for every other state, 2 for a usage error',
          '--refresh   force: write the whole plan again (both files), re-validate with visudo and re-verify, even when the status says up to date; prints the plan and runs it like the install (no question), refuses a foreign file the same way. Use it to repair a rule or a script changed by hand: the status cannot read the root-only rule without your password, refresh rewrites it whatever it holds',
          '--remove   remove exactly what was installed (the rule, then the script), after showing them; a file machine did not write is never touched; afterwards the status must read not installed, else it fails with what is left (path, owner) and the sudo command to remove it',
          '--yes   kept for compatibility, no question is asked any more (sudo asks your password: a terminal is required, e.g. `ssh -t` on a remote box)',
          'Safe to run again: "already installed, up to date"; an outdated script is replaced after the plan shows the hashes. A file at those paths without the "# managed by machine install suspend" line is refused',
          'After it: allow it on the ADMIN machine with `machine admin allow <this machine> --shell sh -- /usr/local/bin/machine-suspend`, call it with `machine run <this machine> -- /usr/local/bin/machine-suspend`, wake it with `machine wake <this machine>`',
          'Consequence: once the command is allowed in the DEFAULT list, every trusted peer can suspend this machine (a per-peer list restricts that: `machine policy allow --peer <machine>` in mode local)',
        ],
        examples: ['machine install suspend --dry-run', 'machine install suspend', 'machine install suspend --check', 'machine install suspend --refresh', 'machine install suspend --remove'],
      },
      {
        name: 'idle-suspend',
        usage: 'idle-suspend [--minutes <1..1440>] [--rdp-minutes <1..1440>] [--ssh-minutes <1..1440>] [--wake-grace-minutes <1..60>] [--dry-run | --check | --refresh | --remove] [--yes] [--json]',
        text: 'Linux only: suspend THIS machine by itself when it is really idle, whatever the state of the desktop sessions (a disconnected xrdp session does not keep it awake). Installs three root-owned files through sudo (your own password, typed to sudo itself): the script /usr/local/bin/machine-idle-suspend and the systemd service and timer machine-idle-suspend (checked every 30 s, 1 min or 2 min, from the smallest of the three minutes options). Prints every file and command, then runs them (no question: the sudo password is the confirmation, Ctrl-C stops before any step)',
        options: [
          '--minutes <1..1440>   idle time before the suspend, default 30; without it an installed script keeps its minutes. The timer runs every 30 s, 1 min or 2 min (the smallest of --minutes, --rdp-minutes and --ssh-minutes decides: below 10 min every 30 s, 10 to 30 min every 1 min, above 30 min every 2 min), so a value below the cadence acts at the first check after it is reached (1 min: at most about 30 s later); very small values can suspend the box between two commands of a short pause: your own choice, it only restricts uptime (no new right for any peer)',
          '--rdp-minutes <1..1440>   input idle time from which an ESTABLISHED RDP connection no longer keeps the box awake, default 20; the box then suspends at the next check once the other checks pass (no extra timer). Without it an installed script keeps its value',
          '--ssh-minutes <1..1440>   input idle time of the TTY (last keystroke, as `w` shows it) from which an ssh session no longer keeps the box awake, default 20; the most recent tty counts, and its traffic is ignored. Anything unreadable (no sshd login process for the connection, no stat of the tty) counts as activity, said in the journal. A connection WITHOUT a tty (scp, rsync, `ssh host command`, the permanent Herdr stream) is tested by its traffic instead: it keeps the box awake while its average rate between two checks (sent + received, one check apart) is at least 2048 B/s (an idle Herdr stream is about 200 B/s), and on its first check (the suspend is delayed by one check). Known limit: a job under 2048 B/s with a low load can still be cut by the suspend (use a tty, `systemd-inhibit --what=sleep` or the keep-awake file for it). Without the flag an installed script keeps its value',
          '--wake-grace-minutes <1..60>   default 5: after every resume the box is not suspended automatically for that long (xprintidle counts the sleep, so right after a wake every reading says idle). A resume is a move of the kernel counter /sys/power/suspend_stats/success, seen at the first check after the wake (at most one cadence late; the grace counts from that check). A counter that cannot be read counts as a resume ONCE and is named on every journal line afterwards, so the grace never blocks for ever. Journal: `not idle: wake grace (N min left)`. Without the flag an installed script keeps its value',
          'Idle means ALL true for that long: no established machine peer connection; every established ssh connection (22) is tested: one with a tty counts while its last input is more recent than --ssh-minutes, one without a tty counts while its traffic is at least 2048 B/s; an established RDP connection (3389) counts only while the X input of the session (xprintidle: sudo apt install xprintidle) is more recent than that time, and always counts when xprintidle is missing or unreadable; no machine request accepted, completed or held in the audit log and no open hold; load average over 5 min under 0.30; no sleep inhibitor in block mode; no /run/machine-keep-awake and no <config dir>/keep-awake file (content "keep awake until <epoch>" limits it in time)',
          'Anything unreadable counts as NOT idle: it never suspends on an error. After a resume nothing suspends the box for --wake-grace-minutes, then the idle time restarts from zero. Every check writes ONE line to the journal (2880 lines a day at 30 s). The first check at or after the threshold only confirms ("idle ... confirming at the next check"), the next one suspends: with an RDP connection the box suspends --rdp-minutes + 1 to 2 checks after the last input (20 min, checked every 1 min: 21 to 22 min), without one about 2 x --minutes (the input must be --minutes old, then the --minutes timer); --dry-run and --check print the delay computed for your options. Every decision is in the journal: journalctl -t machine-idle-suspend; --check and `machine status` show the last one when your user can read the journal',
          '--dry-run   print the plan (files, commands) and change nothing, not even by running sudo; needs no terminal',
          '--check   the status of this item (also whether the timer runs), without changing anything and without a password; exit 0 only when installed and up to date, 1 for every other state, 2 for a usage error',
          '--refresh   write the whole plan again (all three files) and restart the timer; use it to change --minutes or to repair a file changed by hand',
          '--remove   disable the timer, then remove exactly the three files; a file machine did not write is never touched; afterwards the status must read not installed',
          '--yes   kept for compatibility, no question is asked any more (sudo asks your password: a terminal is required, e.g. `ssh -t` on a remote box)',
          'Consequence: it only RESTRICTS uptime (the box suspends itself); no network surface, no right for any peer. Keep it awake on purpose with the keep-awake files',
        ],
        examples: ['machine install idle-suspend --dry-run', 'machine install idle-suspend --minutes 30', 'machine install idle-suspend --minutes 5 --rdp-minutes 20 --ssh-minutes 20 --refresh', 'machine install idle-suspend --check', 'machine install idle-suspend --remove'],
      },
    ],
    examples: ['machine install', 'machine install status', 'machine install suspend --dry-run', 'machine install suspend', 'machine install suspend --refresh'],
  },
  {
    name: 'audit',
    summary: 'the audit log of this machine: its segments, its hash chain, its size (local files, no relay)',
    bare: 'needs a subcommand (verify, prune or migrate): it prints the list of them and exits 2',
    subs: [
      {
        name: 'verify',
        usage: 'verify [--active | --segment <firstSeq>] [--json]',
        text: 'verify the hash chain of the audit log in full: every segment from its own first entry, the junctions between segments, the seal entries against the files',
        options: [
          '--active   only the active file (<config dir>/audit.log)',
          '--segment <firstSeq>   only the archive that starts at that seq (the first number of its name, audit.<firstSeq>-<lastSeq>.log)',
          'Read-only; needs no daemon, no relay and no passphrase; exit 0 when clean (warnings are not failures), 1 when broken, 2 for a usage error',
          'A failure names the file, the entry and the fix. The chain cannot show a cut at the END of the newest segment (T-27): the command says so',
        ],
        examples: ['machine audit verify', 'machine audit verify --active', 'machine audit verify --segment 0 --json'],
      },
      {
        name: 'prune',
        usage: 'prune --keep <n> [--dry-run] [--yes]',
        text: 'delete the oldest archived segments, keep the newest n; the deletion is chained in the log (an `audit-pruned` entry) BEFORE any file is deleted',
        options: [
          '--keep <n>   the number of newest archives to keep (1 or more, no default: pruning deletes history; machine warns above 20 archives)',
          '--dry-run   list what would be deleted, change nothing',
          '--yes   skip the y/N question (scripts); without it a terminal is required',
          'The daemon never deletes a segment. Needs the daemon stopped (it appends to, rotates and prunes the log itself). After the first prune a build older than segments can never verify the log again',
        ],
        examples: ['machine audit prune --keep 20 --dry-run', 'machine audit prune --keep 20'],
      },
      {
        name: 'migrate',
        usage: 'migrate [--dry-run]',
        text: 'cut an audit.log above 4 MiB into segments of at most 4 MiB, byte for byte (no line is rewritten, the original sha256 is recorded in audit-archive/migration.json)',
        options: [
          '--dry-run   print the plan, write nothing',
          'The daemon migrates a log above 4 MiB by itself when it starts; this command is for a machine where it does not run. Needs the daemon stopped',
        ],
        examples: ['machine audit migrate --dry-run', 'machine audit migrate'],
      },
    ],
    examples: ['machine audit verify', 'machine audit prune --keep 20 --dry-run'],
  },
];

export const GROUP_NAMES: string[] = GROUPS.map((g) => g.name);

const find = (name: string | undefined): GroupHelp | undefined => GROUPS.find((g) => g.name === name);

/**
 * `machine alias` (the local aliases) was removed (2026-11-29, user: "local aliases came out of your head, not my request"). Only the admin-signed network
 * aliases remain; every alias is a network alias. Exit 2 with the way out, never a silent no-op.
 */
export const LOCAL_ALIASES_REMOVED: UsageProblem = {
  cause: 'local aliases were removed: `machine alias` no longer exists.',
  fix: 'machine admin alias set <alias> <machine>',
  detail: 'every alias is now a network alias, signed by the admin and the same on every machine (`machine admin alias --help` shows the other forms; `machine list` shows the aliases of each machine); an alias left by an older build in state.json is ignored and named in a warning',
};

/** The usage error of an unknown subcommand: names it, the one-line list of the group and where the help is. */
export function unknownSubcommandMessage(group: string, sub: string | undefined): string {
  const g = find(group);
  if (g === undefined) {
    throw new Error(`no help for the command group "${group}"`);
  }
  // `machine peer wake` was renamed `machine wake`: a user of the old form is told, not left with a bare "unknown".
  // `machine admin distribute` was renamed `machine admin resend` (the name now belongs to the top-level `machine distribute`).
  const renamed = group === 'admin' && sub === 'distribute' ? ' (`machine admin distribute` was renamed: use `machine admin resend`)' : group === 'peer' && sub === 'wake' ? ' (`machine peer wake` was renamed: use `machine wake <machine>`)' : '';
  const what = sub === undefined ? `${group} needs a subcommand` : `unknown ${group} subcommand "${sub}"${renamed}`;
  return `${what}: machine ${group} ${g.subs.map((s) => s.name).join(' | ')}; see \`machine ${group} --help\``;
}

/** The unknown (or missing) subcommand as cause + fix: the one-line list of the group goes to the log. */
export function unknownSubcommandProblem(group: string, sub: string | undefined): UsageProblem {
  const detail = unknownSubcommandMessage(group, sub);
  // `machine peer wake` was renamed `machine wake`: the fix is the new command.
  if (group === 'admin' && sub === 'distribute') {
    return { cause: 'unknown admin subcommand "distribute": it was renamed.', fix: 'machine admin resend <machine|uuid>', detail };
  }
  if (group === 'peer' && sub === 'wake') {
    return { cause: 'unknown peer subcommand "wake": it was renamed.', fix: 'machine wake <machine>', detail };
  }
  return { cause: sub === undefined ? `\`machine ${group}\` needs a subcommand.` : `unknown ${group} subcommand "${sub}".`, fix: `machine ${group} --help`, detail };
}

function indentLines(lines: string[], indent: string): string[] {
  return lines.map((l) => `${indent}${l}`);
}

function groupText(g: GroupHelp): string {
  const lines = [
    `machine ${g.name} - ${g.summary}`,
    '',
    `Usage: machine ${g.name} [<subcommand>] [options]`,
    `Without a subcommand, \`machine ${g.name}\` ${g.bare}.`,
    '',
    'Subcommands:',
  ];
  for (const s of g.subs) {
    lines.push('', `  ${s.usage}`, `      ${s.text}`);
    for (const o of s.options ?? []) lines.push(`        ${o}`);
  }
  lines.push('', 'Options of every command:', ...indentLines(GLOBAL, '  '), '', 'Examples:', ...indentLines(g.examples, '  '), '', `One subcommand: machine ${g.name} <subcommand> --help. All commands: machine --help`);
  return `${lines.join('\n')}\n`;
}

function subText(g: GroupHelp, s: SubHelp): string {
  const lines = [`machine ${g.name} ${s.usage}`, '', s.text, ''];
  if (s.options !== undefined && s.options.length > 0) {
    lines.push('Arguments and options:', ...indentLines(s.options, '  '), '');
  }
  lines.push('Options of every command:', ...indentLines(GLOBAL, '  '), '', 'Examples:', ...indentLines(s.examples, '  '), '', `All subcommands: machine ${g.name} --help`);
  return `${lines.join('\n')}\n`;
}

/** The answer of a help request: text for stdout (exit 0), or a usage error for stderr (exit 2). */
export type HelpAnswer = { kind: 'global' } | { kind: 'text'; text: string } | { kind: 'error'; problem: UsageProblem };

/** Is `name` something `machine help <name>` answers: a command group, or a topic (a command, start, options, exit-codes, <group>-reference)? */
export function hasHelpTopic(name: string): boolean {
  return find(name) !== undefined || Object.hasOwn(HELP_TOPICS, name);
}

function topic(group: string | undefined, sub: string | undefined): HelpAnswer {
  const g = find(group);
  if (g === undefined) {
    const text = group === undefined ? undefined : HELP_TOPICS[group];
    if (text !== undefined && Object.hasOwn(HELP_TOPICS, group as string) && sub === undefined) {
      return { kind: 'text', text };
    }
    return { kind: 'error', problem: { cause: `unknown help topic "${[group, sub].filter((x) => x !== undefined).join(' ')}".`, fix: 'machine --help', detail: `the command groups are ${GROUP_NAMES.join(', ')}; the topics are ${Object.keys(HELP_TOPICS).join(', ')}` } };
  }
  if (sub === undefined) {
    return { kind: 'text', text: groupText(g) };
  }
  const s = g.subs.find((x) => x.name === sub);
  if (s === undefined) {
    // `machine peer wake` was renamed `machine wake`: a user of the old form is told, not left with a bare "unknown".
    if (g.name === 'peer' && sub === 'wake') {
      return { kind: 'error', problem: { cause: 'unknown peer subcommand "wake": it was renamed.', fix: 'machine wake <machine>' } };
    }
    return { kind: 'error', problem: { cause: `unknown ${g.name} subcommand "${sub}".`, fix: `machine ${g.name} --help`, detail: unknownSubcommandMessage(g.name, sub) } };
  }
  return { kind: 'text', text: subText(g, s) };
}

/** The help of a group, for a bare group that has no read-only view of its own. */
export function groupHelpText(group: string): string {
  const answer = topic(group, undefined);
  if (answer.kind !== 'text') {
    throw new Error(`no help for the command group "${group}"`);
  }
  return answer.text;
}

/**
 * Is this command line a help request, and what does it ask? `--help`, `machine help [<group> [<sub>]]`,
 * `machine <group> help [<sub>]`, `machine <group> <sub> --help`. Anything else: undefined.
 */
export function helpRequest(positional: string[], helpFlag: boolean): HelpAnswer | undefined {
  const [first, second, third] = positional;
  // `machine alias ...` (any form, `--help` and `help` included) and `machine help alias`: the group was removed, say where aliases are now.
  if (first === 'alias' || (first === 'help' && second === 'alias')) {
    return { kind: 'error', problem: LOCAL_ALIASES_REMOVED };
  }
  if (first === 'help') {
    return second === undefined ? { kind: 'global' } : topic(second, third);
  }
  if (find(first) !== undefined) {
    if (second === 'help') {
      return topic(first, third);
    }
    if (helpFlag) {
      // `machine admin policy ops --help`: a subcommand of two words has its own text.
      const two = second !== undefined && third !== undefined ? find(first)?.subs.find((x) => x.name === `${second} ${third}`) : undefined;
      return topic(first, two !== undefined ? `${second} ${third}` : second);
    }
  }
  // `machine ping --help`: the text of that command (a command that is not a group has a topic).
  if (helpFlag && first !== undefined && Object.hasOwn(HELP_TOPICS, first) && second === undefined) {
    return { kind: 'text', text: HELP_TOPICS[first] as string };
  }
  return helpFlag ? { kind: 'global' } : undefined;
}

/** The top-level commands of the global help that are not command groups (the groups are `GROUPS`). */
export const TOP_LEVEL_COMMANDS: string[] = ['setup', 'init', 'status', 'list', 'resolve', 'allowed', 'run', 'batch-allow', 'send', 'outbox', 'inbox', 'distribute', 'run-defaults', 'hold-limits', 'carry', 'ping', 'daemon', 'stop', 'join', 'requests', 'log', 'wake', 'wake-info', 'network'];

/**
 * Every command id of the CLI, as the help prints it: a top-level command (`status`), a group alone (`admin`, which shows a read-only view) and each
 * subcommand (`admin allow`). The single list the parity map (parityMap.ts) must cover.
 */
export function allCommandIds(): string[] {
  const ids = [...TOP_LEVEL_COMMANDS];
  for (const g of GROUPS) {
    ids.push(g.name);
    for (const s of g.subs) ids.push(`${g.name} ${s.name}`);
  }
  return ids;
}
