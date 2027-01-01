import { existsSync, linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import {
  DEFAULT_APPLY_WINDOW_SECONDS,
  PASSPHRASE_MIN_LENGTH,
  PASSPHRASE_RECOMMENDED_LENGTH,
  adminKeyHint,
  checkHint,
  checkPassphrase,
  commandForHint,
  decryptAdminKey,
  encryptAdminKey,
  entryKey,
  generateSigningKeyPair,
  isTyped,
  blockedList,
  commandAliasView,
  keyId,
  nextCommandAliasBody,
  nextDenyBody,
  nextPolicyBody,
  parseTemplate,
  resolveMachineRef,
  signPolicy,
  templateExamples,
  type AdminKeyEnvelope,
  type BlockedEntryView,
  type CommandAliasView,
  type DenyEntry,
  type InputDeclaration,
  type LifetimeInput,
  type PolicyBody,
  type PolicyEntry,
  type Shell,
  type SignedPolicy,
  type SigningKeyPair,
} from '@wadeck-app/machine-core';
import { auditSignedPolicy, policyAuditVia } from './policyAuditCli.js';
import { PASSPHRASE_ATTEMPTS, askHint, withPassphraseRetry, WrongPassphraseError, type PassphraseIo, type Prompt } from './admin.js';
import { unchangedMessage } from './adminAllow.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { refuseUnsafePathTokens, unsafeTypedWarnings } from './allowSafety.js';
import { unchangedBlockMessage, widensLine } from './adminBlock.js';
import { blockedSection, blocksStopLine, blockLine, buildBlockEntry, overlapLines, storedWithBlocksNote, typedBlockSummary } from './blockText.js';
import { aliasChangeLines, aliasChecks, aliasInUseMessage, aliasListLines } from './cmdAliasText.js';
import { readActors } from './log/actorStore.js';
import { buildAllowEntry, entryLine, expandedText, expansionLines, inputSummary, leftOutLines, platformOfShell, prunedLines, renewalLines, typedSummary } from './allowText.js';
import { FileUsageStore } from './stores.js';
import { join } from 'node:path';
import { renameWithRetry, writeFileAtomic } from './fsutil.js';
import { clockText, relativeText } from './humanTime.js';
import { exportMachineInfo, installPolicy, loadNetwork, activePolicyState } from './network.js';
import { existingPolicyFiles, localPolicyKeyFile, modeFileContent, policyModeFile, readPolicyMode } from './policyMode.js';
import { PromptTimeoutError } from './prompt.js';
import { networkAliasMap } from './aliasesStore.js';

// Policy mode `local` (hard rule 4 as amended): this machine manages its own allow list with its OWN policy key, independent of the
// admin machine. The passphrase is asked every time (nothing is cached), at the hidden prompt only.

const KEY_LABEL = 'local policy key file';
const PASSPHRASE_PROMPT = 'Local policy passphrase: ';

/** Same envelope and rules as the admin key; the advice never offers a generated passphrase (the local key has none). */
const LOCAL_FIX = 'type a longer one';

export interface LocalIo {
  prompt: Prompt;
  /** A visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn: (text: string) => void;
  /** `out.detail`: the facts the screen does not print (the command log). */
  detail?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
}

const isYes = (answer: string): boolean => /^\s*(y|yes)\s*$/i.test(answer);

export async function confirm(io: LocalIo, question: string, whatNotDone: string, command: string): Promise<void> {
  let answer: string;
  try {
    answer = await io.ask(question);
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new Error(`no terminal to confirm: run \`${command}\` in a terminal window. ${whatNotDone}`);
  }
  if (!isYes(answer)) {
    throw new Error(`not confirmed: ${whatNotDone}`);
  }
}


/** A file that appears complete or not at all, and never over an existing file. */
function writeNewFile(file: string, content: string, mode: number): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, content, { flag: 'wx', mode });
  try {
    linkSync(temp, file);
  } finally {
    unlinkSync(temp);
  }
}

function readKeyEnvelope(configDir: string): AdminKeyEnvelope {
  const file = localPolicyKeyFile(configDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`the encrypted local policy key ${file} is missing: this machine cannot sign its allow list. The way back to the admin without the key is in getting-started.md ("Forgotten local passphrase": delete the local files by hand while the daemon is stopped)`);
    }
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as AdminKeyEnvelope;
  } catch {
    throw new Error(`${file} is corrupt or invalid (not a key file): restore it from a backup`);
  }
}

/** The passphrase is typed now, every time; the hint (stored in clear in the key file) is shown above the prompt. */
export async function unlockLocalKey(configDir: string, expectedPublicKey: string, prompt: Prompt): Promise<SigningKeyPair> {
  const envelope = readKeyEnvelope(configDir);
  const file = localPolicyKeyFile(configDir);
  let hint: string | undefined;
  try {
    hint = adminKeyHint(envelope);
  } catch (e) {
    throw new Error(`${(e as Error).message.replace('admin key file', KEY_LABEL)} (${file})`);
  }
  const passphrase = await prompt(hint === undefined ? PASSPHRASE_PROMPT : `Hint: ${hint}\n${PASSPHRASE_PROMPT}`);
  let pair: SigningKeyPair;
  try {
    pair = decryptAdminKey(envelope, passphrase, KEY_LABEL);
  } catch (e) {
    const message = `${(e as Error).message} (${file})`;
    // The only cause a new answer can fix: the file is readable, the passphrase does not open it.
    if (/: wrong passphrase or damaged key file$/.test((e as Error).message)) {
      throw new WrongPassphraseError(message);
    }
    throw new Error(message);
  }
  if (pair.publicKey !== expectedPublicKey) {
    throw new Error(`the local policy key file does not match the public key pinned in ${policyModeFile(configDir)}: one of them was replaced; restore the right file`);
  }
  return pair;
}

/**
 * A new local passphrase, typed twice at the hidden prompt, with the rules of the admin key (decision 51 and 57): a mistake is asked again,
 * PASSPHRASE_ATTEMPTS attempts in all. Unlike the admin key there is no generated passphrase: an empty answer is refused.
 */
async function askLocalPassphrase(io: LocalIo & PassphraseIo, hint: string | undefined): Promise<{ passphrase: string; hint: string | undefined }> {
  io.say(
    `The local passphrase protects the key that signs the allow list of THIS machine: whoever has it and a copy of this machine's files decides what peers may run here.\nAt least ${PASSPHRASE_MIN_LENGTH} characters, ${PASSPHRASE_RECOMMENDED_LENGTH} or more recommended. It is asked every time you change the list; nothing is cached, and it cannot be recovered.\n\n`,
  );
  const again = (reason: string, attempt: number, final: string): void => {
    if (attempt >= PASSPHRASE_ATTEMPTS) {
      throw new Error(final);
    }
    io.warn(`[warn] ${reason}. Try again (attempt ${attempt} of ${PASSPHRASE_ATTEMPTS} used)\n`);
  };
  for (let attempt = 1; ; attempt++) {
    let first: string;
    try {
      first = await io.prompt(PASSPHRASE_PROMPT);
    } catch (e) {
      if (e instanceof PromptTimeoutError) {
        throw e;
      }
      throw new Error(`${(e as Error).message}; a local policy key needs a passphrase typed at a terminal. Nothing was created`);
    }
    if (first.length === 0) {
      throw new Error('a passphrase is required: the local policy key cannot be created without one. Nothing was created');
    }
    const check = checkPassphrase(first, LOCAL_FIX);
    if (!check.ok) {
      again(check.message, attempt, `${check.message}. Nothing was created`);
      continue;
    }
    const second = await io.prompt('Confirm passphrase: ');
    if (second !== first) {
      again('the two passphrases do not match', attempt, 'the two passphrases do not match: nothing was created, run the command again');
      continue;
    }
    const chosenHint = await askHint(first, { ...(hint !== undefined ? { hint } : {}), say: io.say, warn: io.warn, ask: io.ask });
    const length = Array.from(first.normalize('NFKC')).length;
    if (length < PASSPHRASE_RECOMMENDED_LENGTH) {
      io.warn(`[warn] this passphrase has ${length} characters (${PASSPHRASE_RECOMMENDED_LENGTH} or more is recommended): an encrypted copy of the local key is on this machine, so someone who steals it can try to guess the passphrase offline\n`);
    }
    return { passphrase: first, hint: chosenHint };
  }
}

/** Where the files of the local line go when it is left: renamed next to themselves, never deleted, never reused. */
const archived = (file: string, id: string): string => `${file}.archived-${id.slice(0, 8)}`;

/** The `admin-policy-signed` audit line of a policy signed here with the local key (MACH-168), as the admin commands leave (MACH-149). A line that cannot be written is a warning: the policy IS installed. */
export async function auditLocalPolicy(configDir: string, o: Pick<LocalIo, 'warn'>, signed: SignedPolicy, previous: PolicyBody | undefined, self: { uuid: string; name: string }): Promise<void> {
  const warning = await auditSignedPolicy({ signed, previous, target: self, delivery: 'installed' }, policyAuditVia({ configDir }));
  if (warning !== undefined) {
    o.warn(`[warn] ${warning}\n`);
  }
}

export interface EnableResult {
  keyId: string;
  publicKey: string;
  /** Entries of the admin-signed list that stopped applying (it is kept on disk, ignored in mode local). */
  setAside: number;
}

/** `machine policy local enable`. Nothing is created when it is refused or cancelled. */
export async function runLocalEnable(configDir: string, o: LocalIo & { hint?: string }): Promise<EnableResult> {
  const self = exportMachineInfo(configDir);
  const current = readPolicyMode(configDir);
  if (current.mode === 'local') {
    throw new Error(`this machine already manages its own allow list (policy key ${current.localKeyId}): \`machine policy delegate\` gives it back to the admin, \`machine policy allow\` edits it`);
  }
  const keyFile = localPolicyKeyFile(configDir);
  if (existsSync(keyFile)) {
    throw new Error(`a local policy key file is already there (${keyFile}) although this machine is in mode admin: a previous \`machine policy delegate\` was interrupted, or the file was copied here. It is not used: move it away (or delete it) and run this command again. Nothing was changed`);
  }
  if (o.hint !== undefined) {
    const early = checkHint(o.hint);
    if (!early.ok) {
      throw new Error(`--hint: ${early.message}. Nothing was created`);
    }
  }
  const network = loadNetwork(configDir, o.now());
  const inForce = network.policy;
  o.say(
    [
      `Policy mode local for "${self.name}": this machine will manage its own allow list, with its own policy key, independent of the admin machine.`,
      '  - policies signed by the admin key are REFUSED here from now on (and audited when they arrive through the relay inbox);',
      '  - the allow list starts EMPTY: every command from a peer is refused until you run `machine policy allow`;',
      '  - this changes nothing else: who is trusted and who is revoked still comes from the admin (registrations and revocations).',
      '',
    ].join('\n'),
  );
  // DL-16, Q4: the blocks of the admin-signed list are NOT read in mode local either (kept on disk, unused): said, and a list with only blocks is still asked about.
  const stopLine = blocksStopLine(inForce);
  if (inForce !== undefined && (inForce.defaults.length > 0 || Object.keys(inForce.peers).length > 0 || stopLine !== undefined)) {
    const lines = [
      ...inForce.defaults.map((e) => `    ${entryLine(e, o.now())}`),
      ...Object.entries(inForce.peers).map(([peer, entries]) => `    only for ${peer}: ${entries.map((e) => entryLine(e, o.now())).join('; ')}`),
      ...(inForce.deny ?? []).map((e) => `    blocked: ${blockLine(e)}`),
    ];
    o.say(`The list signed by the admin (version ${inForce.version}) stops applying and is kept on disk, unused:\n${lines.join('\n')}\n${stopLine === undefined ? '' : `[warn] ${stopLine}: the commands they refuse can run here as soon as you allow them; add the blocks you still want with \`machine policy block\`.\n`}Add again what you still want with \`machine policy allow\`.\n\n`);
    await confirm(o, 'Stop applying the admin-signed list and manage it locally? [y/N] ', 'Nothing was created or changed', 'machine policy local enable');
  }
  const { passphrase, hint } = await askLocalPassphrase(o, o.hint);
  const pair = generateSigningKeyPair();
  const envelope = encryptAdminKey(pair, passphrase, hint !== undefined ? { hint } : {});
  const id = keyId(pair.publicKey);
  writeNewFile(keyFile, `${JSON.stringify(envelope, null, 2)}\n`, 0o600);
  try {
    // An old local policy document (an interrupted delegate) is not verifiable with the new key: moved aside, said.
    // Both names: the file of a list with blocks too (deny-list.md, Q1).
    for (const staleFile of existingPolicyFiles(configDir, 'local')) {
      renameWithRetry(staleFile, archived(staleFile, id));
      o.say(`[info] an old local policy file was moved to ${archived(staleFile, id)}\n`);
    }
    // The mode file comes last: it is what switches the machine over.
    writeFileAtomic(policyModeFile(configDir), modeFileContent({ mode: 'local', localPublicKey: pair.publicKey, localKeyId: id, since: o.now() }), 0o644);
  } catch (e) {
    unlinkSync(keyFile);
    throw new Error(`cannot switch this machine to mode local: ${(e as Error).message}; nothing changed`);
  }
  return { keyId: id, publicKey: pair.publicKey, setAside: (inForce?.defaults.length ?? 0) + Object.values(inForce?.peers ?? {}).reduce((n, l) => n + l.length, 0) };
}

export interface DelegateResult {
  archivedKey: string;
  archivedPolicy: string | undefined;
}

/** `machine policy delegate`: leave mode local. The effective list becomes EMPTY until the admin signs one. */
export async function runDelegate(configDir: string, o: LocalIo): Promise<DelegateResult> {
  const mode = readPolicyMode(configDir);
  if (mode.mode !== 'local') {
    throw new Error('the allow list of this machine is already managed by the admin: nothing to give back (`machine policy local enable` is the way to manage it locally)');
  }
  const self = exportMachineInfo(configDir);
  const network = loadNetwork(configDir, o.now());
  const entries = (network.policy?.defaults.length ?? 0) + Object.values(network.policy?.peers ?? {}).reduce((n, l) => n + l.length, 0);
  const keyFile = localPolicyKeyFile(configDir);
  o.say(
    [
      `Giving the allow list of "${self.name}" back to the admin:`,
      `  - the local list${network.policy === undefined ? ' (none is installed)' : ` (version ${network.policy.version}, ${entries} entr${entries === 1 ? 'y' : 'ies'})`} stops applying: the allow list becomes EMPTY, every command from a peer is refused,`,
      '    until the admin signs and sends a policy for this machine (`machine admin allow <this machine> -- <command>` on the admin machine);',
      ...(blocksStopLine(network.policy) === undefined ? [] : [`  - [warn] ${blocksStopLine(network.policy) as string} (the local blocks are archived with the local list; the admin's blocks apply again only once the admin signs a policy for this machine);`]),
      `  - the local policy key is archived next to its place (${archived(keyFile, mode.localKeyId)}), no longer used; delete it by hand when you do not need it any more;`,
      '  - an admin-signed policy is accepted again, a document signed by the local key is refused.',
      '',
    ].join('\n'),
  );
  await confirm(o, 'Give the allow list back to the admin, leaving it EMPTY until then? [y/N] ', 'Nothing was changed', 'machine policy delegate');
  await withPassphraseRetry(() => unlockLocalKey(configDir, mode.localPublicKey, o.prompt), (line) => o.say(`${line}\n`));

  // Order: first what makes the admin line empty (the old admin list never comes back by itself), then the mode switch, then the archive.
  for (const adminFile of existingPolicyFiles(configDir, 'admin')) renameWithRetry(adminFile, archived(adminFile, mode.localKeyId));
  unlinkSync(policyModeFile(configDir));
  const archivedKey = archived(keyFile, mode.localKeyId);
  renameWithRetry(keyFile, archivedKey);
  let archivedPolicy: string | undefined;
  for (const localFile of existingPolicyFiles(configDir, 'local')) {
    const moved = archived(localFile, mode.localKeyId);
    renameWithRetry(localFile, moved);
    archivedPolicy ??= moved;
  }
  return { archivedKey, archivedPolicy };
}

export interface LocalAllowOptions extends LocalIo {
  mode: 'allow' | 'remove' | 'list';
  /** The command line (or the template), for `allow` and `remove`. */
  command?: string;
  /** `allow`: --times, --for or --until (permanent when none). */
  lifetime?: LifetimeInput;
  /** `--stdin text|json --stdin-chars ...`: the input the entry accepts (decision 114). */
  input?: InputDeclaration;
  inputAdded?: readonly string[];
  /** `allow --actor <name>`: the entry allows a MESSAGE to this actor (MACH-331). */
  actor?: string;
  /** `allow --renew`: replace the entry even with the same limits; its counter starts again. */
  renew?: boolean;
  /** `remove`: the 1-based place in the list shown by `machine allowed` (or `--list`), instead of the command. */
  index?: number;
  shell?: Shell;
  /** A peer (name, alias, uuid): its OWN list is edited. */
  peer?: string;
  defaultShell: Shell;
}

export type LocalAllowResult =
  | { kind: 'listed'; version: number; policyMode: 'admin' | 'local'; blocked?: BlockedEntryView[] }
  | { kind: 'unchanged'; reason: 'already-allowed' | 'not-allowed' | 'bad-index' | 'ambiguous' }
  | { kind: 'signed'; version: number; keyId: string };

/** `machine policy allow`: the next policy of THIS machine, signed with the local policy key and installed here (no relay involved). */
export async function runLocalAllow(configDir: string, o: LocalAllowOptions): Promise<LocalAllowResult> {
  const self = exportMachineInfo(configDir);
  const mode = readPolicyMode(configDir);
  const network = loadNetwork(configDir, o.now());
  const nameOf = (uuid: string): string => (uuid === self.uuid ? self.name : network.directory.machines().find((m) => m.uuid === uuid)?.name ?? uuid);

  if (o.mode === 'list') {
    const managed = mode.mode === 'local' ? 'managed locally' : 'managed by the admin';
    const current = network.policy;
    if (current === undefined) {
      o.say(`Nothing is allowed on this machine "${self.name}" yet (${managed}): no policy is installed, so every command is refused.\n`);
      return { kind: 'listed', version: 0, policyMode: mode.mode };
    }
    o.say(`Allowed on this machine "${self.name}" (policy version ${current.version}, ${managed}):\n`);
    // The counters live here: a limited entry shows the calls left. A counter file that cannot be read is said, never skipped.
    let counters: FileUsageStore | undefined;
    try {
      counters = new FileUsageStore(join(configDir, 'usage.json'));
    } catch (e) {
      o.warn(`[warn] ${(e as Error).message}; the calls left are not shown\n`);
    }
    const numbered = (entries: PolicyEntry[], scope: string, indent: string): string =>
      entries.flatMap((e, i) => [`${indent}#${i + 1} ${entryLine(e, o.now(), e.limits?.maxCalls === undefined || counters === undefined ? undefined : counters.count(entryKey(scope, e)))}`, ...expansionLines(e, current.aliases, `${indent}    `)]).join('\n');
    o.say(current.defaults.length === 0 ? '  (nothing by default)\n' : `${numbered(current.defaults, 'default', '  ')}\n`);
    for (const [peer, entries] of Object.entries(current.peers)) o.say(`  only for ${nameOf(peer)} (own list, it replaces the default):\n${numbered(entries, peer, '    ')}\n`);
    // The blocks win over every allow above: shown after them (deny-list.md, section 5).
    const blocked = blockedSection(current, '  ');
    if (blocked.length > 0) {
      o.say(`${blocked.join('\n')}\n`);
    }
    if ((current.aliases ?? []).length > 0) {
      o.say(`  Command aliases:\n${aliasListLines(commandAliasView(current), '    ').join('\n')}\n`);
    }
    return { kind: 'listed', version: current.version, policyMode: mode.mode, blocked: blockedList(current) };
  }

  if (mode.mode !== 'local') {
    throw new Error(
      `the allow list of this machine is managed by the admin: change it on the admin machine with \`machine admin allow ${self.name} -- <command>\`, or take it over with \`machine policy local enable\` (this machine then manages its own list and ignores admin-signed policies). Nothing was signed`,
    );
  }

  let peerUuid: string | undefined;
  if (o.peer !== undefined) {
    const peers = network.directory.machines();
    const resolved = resolveMachineRef(o.peer, peers, networkAliasMap(configDir));
    if (!resolved.ok) {
      throw new UnresolvedReferenceError(`${resolved.message} (only a registered peer of this machine can have its own list: \`machine list\`)`);
    }
    peerUuid = resolved.uuid;
  }

  const state = activePolicyState(configDir);
  // The base of the edit: the installed local policy; when none is readable the counters still give the base (a delegate and a new enable keep going from them).
  const current: PolicyBody | undefined =
    network.policy ?? (state.version > 0 ? { v: 1, target: self.uuid, version: state.version, baseVersion: state.version - 1, adminKeyId: mode.localKeyId, issuedAt: 0, notBefore: 0, notAfter: 0, defaults: [], peers: {} } : undefined);

  const command = o.command as string;
  const shell = o.shell ?? o.defaultShell;
  if (o.mode === 'allow' && o.shell === undefined) {
    o.detail?.(`shell "${shell}" chosen from this machine's platform (the commands run here): pass --shell cmd|ps|bash|sh to allow another`);
  }
  // The entry is built (and every refusal of its text or lifetime said) before anything else happens.
  const aliases = current?.aliases ?? [];
  const entry = o.mode === 'allow' ? buildAllowEntry(command, shell, o.lifetime ?? {}, o.now(), o.input, aliases, o.actor) : undefined;
  if (entry !== undefined) {
    refuseUnsafePathTokens(entry, aliases);
  }
  if (entry?.actor !== undefined && !readActors(configDir).some((a) => a.name === entry.actor)) {
    o.warn(`[warn] the actor "${entry.actor}" is not defined on this machine: its messages stay blocked until you run \`machine actor set ${entry.actor} -- <program> [args]\`\n`);
  }
  const edit = nextPolicyBody(
    current,
    { target: self.uuid, adminKeyId: mode.localKeyId, now: o.now(), machineName: self.name, windowSeconds: DEFAULT_APPLY_WINDOW_SECONDS },
    entry !== undefined
      ? { kind: 'allow', entry, ...(peerUuid !== undefined ? { peer: peerUuid } : {}), ...(o.renew === true ? { renew: true } : {}) }
      : { kind: 'remove', ...(o.index !== undefined ? { index: o.index } : { command }), ...(o.shell !== undefined ? { shell: o.shell } : {}), ...(peerUuid !== undefined ? { peer: peerUuid } : {}) },
  );
  const scope = peerUuid === undefined ? 'every trusted peer' : `"${nameOf(peerUuid)}" only`;
  if (!edit.changed) {
    (edit.reason === 'already-allowed' ? o.say : o.warn)(unchangedMessage(edit, `this machine for ${scope}`, o.index !== undefined ? undefined : command, o.index, o.now(), `machine policy allow${peerUuid === undefined ? '' : ` --peer ${nameOf(peerUuid)}`} --remove`));
    return { kind: 'unchanged', reason: edit.reason };
  }

  const { body } = edit;
  o.say(
    [
      ...edit.added.flatMap((e) => [`+ ${entryLine(e, o.now())}  (for ${scope})`, ...expansionLines(e, aliases, '    ')]),
      ...edit.removed.flatMap((e) => [`- ${entryLine(e, o.now())}  (for ${scope})`, ...expansionLines(e, aliases, '    ')]),
      ...renewalLines(edit.renewed, o.now()).map((l) => l.trimStart()),
      ...prunedLines(edit.prunedEntries, o.now()).map((l) => l.trimStart()),
    ].join('\n') + '\n',
  );
  o.detail?.(`policy of this machine "${self.name}" (${self.uuid}): version ${body.baseVersion} -> ${body.version}, ${body.defaults.length} default entr${body.defaults.length === 1 ? 'y' : 'ies'}; may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`);
  // The summary of a typed entry and the cases a type cannot make safe come BEFORE the question and the passphrase.
  if (entry !== undefined) {
    const summary = typedSummary(entry, o.now(), aliases);
    if (summary.length > 0) {
      o.say(`${summary.join('\n')}\n\n`);
    }
    for (const warning of unsafeTypedWarnings(entry, aliases)) o.say(warning);
    if (entry.input !== undefined) {
      o.say(`${inputSummary(entry.input, o.inputAdded ?? []).join('\n')}\n\n`);
    }
  }
  if (edit.seededPeerList && peerUuid !== undefined) {
    const kept = (body.peers[peerUuid] as PolicyEntry[]).length - 1;
    o.say(`[warn] "${nameOf(peerUuid)}" had no list of its own: it now has one, starting with the ${kept} permanent default entr${kept === 1 ? 'y' : 'ies'} plus this one, and later changes of the default list no longer reach it\n`);
    for (const text of leftOutLines(edit.leftOut, nameOf(peerUuid), o.now())) o.say(`${text}\n`);
  } else if (edit.peersWithOwnList.length > 0 && peerUuid === undefined) {
    o.say(`[warn] these peers have their own list and are NOT affected by this change: ${edit.peersWithOwnList.map(nameOf).join(', ')}\n`);
  }

  await confirm(
    o,
    `${o.mode === 'allow' ? 'Allow' : 'Remove'} this on this machine: sign policy version ${body.version} with the local policy key and install it? [y/N] `,
    'Nothing was signed or installed',
    `machine policy allow ${o.mode === 'remove' ? '--remove ' : ''}...`,
  );
  const pair = await withPassphraseRetry(() => unlockLocalKey(configDir, mode.localPublicKey, o.prompt), (line) => o.say(`${line}\n`));
  o.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8, 'local');
  installPolicy(configDir, signed, { now: o.now() });
  o.say('[ok] installed on this machine; the daemon applies it within seconds\n');
  await auditLocalPolicy(configDir, o, signed, network.policy, self);
  // The shell is part of the exact entry and the caller may run another platform: the peer types it (decision 71).
  if (o.mode === 'allow') {
    // For a typed entry the hint shows a command the validator accepts.
    const hintCommand = entry !== undefined && isTyped(entry) ? (templateExamples(parseTemplate(expandedText(entry, aliases) ?? entry.template, shell), platformOfShell(shell)).accepted[0] ?? command) : command;
    const call = o.actor !== undefined ? `machine distribute --actor ${o.actor}` : `machine run ${self.name} --shell ${shell}`;
    o.say(`Then, from another machine: ${call} -- ${commandForHint(hintCommand)}\n`);
  }
  return { kind: 'signed', version: body.version, keyId: mode.localKeyId };
}

export interface LocalBlockOptions extends LocalIo {
  mode: 'block' | 'remove';
  /** The command line (or the template) to block, or to remove by its text. */
  command?: string;
  /** `remove`: the 1-based place in the list of blocks shown by `--list`, instead of the command. */
  index?: number;
  shell?: Shell;
  /** The words of the owner, shown to the caller who is refused (printable ASCII, 1 to 120 characters). */
  reason?: string;
  defaultShell: Shell;
}

export type LocalBlockResult =
  | { kind: 'unchanged'; reason: 'already-blocked' | 'not-blocked' | 'bad-index' | 'ambiguous' }
  | { kind: 'signed'; version: number; keyId: string; blocked: BlockedEntryView[] };

/** `machine policy block`: the next policy of THIS machine with a block added or removed, signed with the local policy key and installed here (no relay involved, no sealed document). */
export async function runLocalBlock(configDir: string, o: LocalBlockOptions): Promise<LocalBlockResult> {
  const self = exportMachineInfo(configDir);
  const mode = readPolicyMode(configDir);
  if (mode.mode !== 'local') {
    throw new Error(
      `the allow list of this machine is managed by the admin: change its blocks on the admin machine with \`machine admin block ${self.name} -- <command>\`, or take the list over with \`machine policy local enable\` (this machine then manages its own list and ignores admin-signed policies, blocks included). Nothing was signed`,
    );
  }
  const network = loadNetwork(configDir, o.now());
  const state = activePolicyState(configDir);
  // The base of the edit: the installed local policy; when none is readable the counters still give the base (a delegate and a new enable keep going from them).
  const current: PolicyBody | undefined =
    network.policy ?? (state.version > 0 ? { v: 1, target: self.uuid, version: state.version, baseVersion: state.version - 1, adminKeyId: mode.localKeyId, issuedAt: 0, notBefore: 0, notAfter: 0, defaults: [], peers: {} } : undefined);

  const command = o.command as string;
  const shell = o.shell ?? o.defaultShell;
  if (o.mode === 'block' && o.shell === undefined) {
    o.detail?.(`shell "${shell}" chosen from this machine's platform (the commands run here): pass --shell cmd|ps|bash|sh to block another; a block is per shell`);
  }
  // The entry is built (and every refusal of its text or reason said) before anything else happens.
  const aliases = current?.aliases ?? [];
  const entry: DenyEntry | undefined = o.mode === 'block' ? buildBlockEntry(command, shell, o.reason, aliases) : undefined;
  const edit = nextDenyBody(current, { target: self.uuid, adminKeyId: mode.localKeyId, now: o.now(), machineName: self.name, windowSeconds: DEFAULT_APPLY_WINDOW_SECONDS }, entry !== undefined ? { kind: 'block', entry } : { kind: 'unblock', ...(o.index !== undefined ? { index: o.index } : { command }), ...(o.shell !== undefined ? { shell: o.shell } : {}) });
  if (!edit.changed) {
    (edit.reason === 'already-blocked' ? o.say : o.warn)(unchangedBlockMessage(edit, 'this machine', o.index !== undefined ? undefined : command, o.index, 'machine policy allow --list', 'machine policy block --remove'));
    return { kind: 'unchanged', reason: edit.reason };
  }

  const { body } = edit;
  const nameOf = (uuid: string): string => (uuid === self.uuid ? self.name : network.directory.machines().find((m) => m.uuid === uuid)?.name ?? uuid);
  o.say(
    [
      ...edit.added.flatMap((e) => [`+ block ${blockLine(e)}`, ...expansionLines(e, aliases, '    ')]),
      ...edit.removed.flatMap((e) => [`- block ${blockLine(e)}`, ...expansionLines(e, aliases, '    ')]),
    ].join('\n') + '\n',
  );
  o.detail?.(`policy of this machine "${self.name}" (${self.uuid}): version ${body.baseVersion} -> ${body.version}, ${(body.deny ?? []).length} block(s), ${body.defaults.length} default allow entr${body.defaults.length === 1 ? 'y' : 'ies'}; may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`);
  if (entry !== undefined) {
    const summary = typedBlockSummary(entry, aliases);
    if (summary.length > 0) {
      o.say(`${summary.join('\n')}\n\n`);
    }
    const overlap = overlapLines(edit.overlap, entry, nameOf, o.now());
    if (overlap.length > 0) {
      o.say(`${overlap.join('\n')}\n`);
    }
  } else {
    o.say(`${widensLine('this machine')}\n`);
  }

  await confirm(
    o,
    `${o.mode === 'block' ? 'Block' : 'Remove the block of'} this on this machine: sign policy version ${body.version} with the local policy key and install it? [y/N] `,
    'Nothing was signed or installed',
    `machine policy block ${o.mode === 'remove' ? '--remove ' : ''}...`,
  );
  const pair = await withPassphraseRetry(() => unlockLocalKey(configDir, mode.localPublicKey, o.prompt), (line) => o.say(`${line}\n`));
  o.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8, 'local');
  installPolicy(configDir, signed, { now: o.now() });
  o.say('[ok] installed on this machine; the daemon applies it within seconds\n');
  await auditLocalPolicy(configDir, o, signed, network.policy, self);
  const stored = storedWithBlocksNote(configDir, body, 'local');
  if (stored !== '') {
    o.say(stored);
  }
  return { kind: 'signed', version: body.version, keyId: mode.localKeyId, blocked: blockedList(body) };
}

export interface LocalCmdAliasOptions extends LocalIo {
  mode: 'set' | 'remove' | 'list';
  name?: string;
  /** `set`: the text, ONE argument, taken verbatim. */
  text?: string;
}

export type LocalCmdAliasResult =
  | { kind: 'listed'; version: number; policyMode: 'admin' | 'local'; aliases: CommandAliasView[] }
  | { kind: 'unchanged'; reason: 'unchanged' | 'not-defined' | 'in-use' }
  | { kind: 'signed'; version: number; keyId: string; aliases: CommandAliasView[] };

/** `machine policy cmd-alias`: the command aliases of THIS machine, signed with the local policy key and installed here (command-aliases.md section 7). Same approval as the admin form. */
export async function runLocalCmdAlias(configDir: string, o: LocalCmdAliasOptions): Promise<LocalCmdAliasResult> {
  const self = exportMachineInfo(configDir);
  const mode = readPolicyMode(configDir);
  const network = loadNetwork(configDir, o.now());
  if (o.mode === 'list') {
    const view = network.policy === undefined ? [] : commandAliasView(network.policy);
    o.say(`Command aliases on this machine "${self.name}"${network.policy === undefined ? ': no policy is installed' : ` (policy version ${network.policy.version}, ${mode.mode === 'local' ? 'managed locally' : 'managed by the admin'})`}:\n${aliasListLines(view, '  ').join('\n')}\n`);
    return { kind: 'listed', version: network.policy?.version ?? 0, policyMode: mode.mode, aliases: view };
  }
  if (mode.mode !== 'local') {
    throw new Error(
      `the allow list of this machine is managed by the admin: define the command alias on the admin machine with \`machine admin cmd-alias set ${self.name} <name> "<text>"\`, or take the list over with \`machine policy local enable\`. Nothing was signed`,
    );
  }
  const state = activePolicyState(configDir);
  const current: PolicyBody | undefined =
    network.policy ?? (state.version > 0 ? { v: 1, target: self.uuid, version: state.version, baseVersion: state.version - 1, adminKeyId: mode.localKeyId, issuedAt: 0, notBefore: 0, notAfter: 0, defaults: [], peers: {} } : undefined);
  const nameOf = (uuid: string): string => (uuid === self.uuid ? self.name : network.directory.machines().find((m) => m.uuid === uuid)?.name ?? uuid);
  const name = o.name as string;
  const edit = nextCommandAliasBody(current, { target: self.uuid, adminKeyId: mode.localKeyId, now: o.now(), machineName: self.name, windowSeconds: DEFAULT_APPLY_WINDOW_SECONDS }, o.mode === 'set' ? { kind: 'set', name, text: o.text as string } : { kind: 'remove', name });
  if (!edit.changed) {
    if (edit.reason === 'in-use') {
      throw new Error(aliasInUseMessage(name, edit.uses, self.name, 'machine policy', nameOf));
    }
    if (edit.reason === 'not-defined') {
      throw new Error(`<@${name}> is not defined on this machine: nothing to remove. \`machine policy cmd-alias list\` shows the definitions. Nothing was signed`);
    }
    o.say(`<@${name}> is already defined on this machine with this exact text: nothing to change, nothing was signed\n`);
    return { kind: 'unchanged', reason: edit.reason };
  }
  const checks = aliasChecks(edit);
  if (checks.refusals.length > 0) {
    throw new Error(checks.refusals.join('\n'));
  }
  const { body } = edit;
  o.say(`${aliasChangeLines(edit, self.name, nameOf).join('\n')}\n`);
  for (const warning of checks.warnings) o.say(warning);
  o.detail?.(`policy of this machine "${self.name}" (${self.uuid}): version ${body.baseVersion} -> ${body.version}; may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`);
  await confirm(
    o,
    `${o.mode === 'remove' ? 'Remove' : edit.before === undefined ? 'Define' : 'Change'} <@${name}> on this machine: sign policy version ${body.version} with the local policy key and install it? [y/N] `,
    'Nothing was signed or installed',
    `machine policy cmd-alias ${o.mode === 'remove' ? 'rm' : 'set'} ...`,
  );
  const pair = await withPassphraseRetry(() => unlockLocalKey(configDir, mode.localPublicKey, o.prompt), (line) => o.say(`${line}\n`));
  o.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8, 'local');
  installPolicy(configDir, signed, { now: o.now() });
  o.say('[ok] installed on this machine; the daemon applies it within seconds\n');
  await auditLocalPolicy(configDir, o, signed, network.policy, self);
  return { kind: 'signed', version: body.version, keyId: mode.localKeyId, aliases: commandAliasView(body) };
}
