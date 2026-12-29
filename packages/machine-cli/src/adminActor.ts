import { DEFAULT_APPLY_WINDOW_SECONDS, nextActorBody, signPolicy, type ActorDefinition, type ActorEdit, type PolicyBody } from '@wadeck-app/machine-core';
import { actorLines } from './actorText.js';
import { withPassphraseRetry, type Prompt } from './admin.js';
import { adminEditBase, policyPendingFile } from './adminAllow.js';
import { guardAdminTarget } from './adminTargetGuard.js';
import type { UsageProblem } from './cliTypes.js';
import { adminRelayAccess, type distributePolicy } from './distribute.js';
import { prepareEditBase, type PreparedBase, type SessionRunner } from './editBase.js';
import { activePolicyState, exportMachineInfo, installPolicy, loadNetwork } from './network.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { policyAuditVia, type PolicyAuditWriter } from './policyAuditCli.js';
import { confirm, unlockLocalKey, type LocalIo } from './policyLocal.js';
import { readPolicyMode } from './policyMode.js';
import { sendSignedPolicy } from './policySend.js';
import type { RelayClient } from './relayClient.js';
import { problem } from './usageFail.js';

// `machine admin actor` and `machine policy actor` (MACH-331): the actors of ONE machine, a name and the command that starts it. The command runs on that machine, so a
// definition is part of its signed policy: shown whole BEFORE the question and the passphrase.

type Program = 'machine admin' | 'machine policy';
type Mode = 'set' | 'remove' | 'list';

export type ActorWords = { ok: true; mode: Mode; reference?: string; name?: string; command?: string[] } | { ok: false; problem: UsageProblem };

export const actorUsage = (program: Program): string => {
  const on = program === 'machine admin' ? ' <machine>' : '';
  return `usage: ${program} actor set${on} <name> -- <program> [args] | ${program} actor rm${on} <name> | ${program} actor list${on}`;
};

/** `words`: the positional words after `actor`; `passthrough`: the words after `--` (the start command). */
export function actorWords(words: string[], passthrough: string[], program: Program): ActorWords {
  const [op, ...args] = words;
  const admin = program === 'machine admin';
  const bad = (cause: string, fix: string): ActorWords => ({ ok: false, problem: problem(cause, fix, actorUsage(program)) });
  const mode: Mode | undefined = op === 'set' ? 'set' : op === 'rm' || op === 'remove' ? 'remove' : op === 'list' ? 'list' : undefined;
  if (mode === undefined) {
    return bad(op === undefined ? `\`${program} actor\` needs an operation: set, rm or list.` : `unknown actor operation "${op}".`, `${program} actor list${admin ? ' <machine>' : ''}`);
  }
  const reference = admin ? args.shift() : undefined;
  const on = reference === undefined ? (admin ? ' <machine>' : '') : ` ${reference}`;
  const name = mode === 'list' ? undefined : args.shift();
  const form = `${program} actor ${mode === 'remove' ? 'rm' : mode}${on}${mode === 'list' ? '' : ` ${name ?? '<name>'}`}${mode === 'set' ? ' -- <program> [args]' : ''}`;
  if (admin && reference === undefined) {
    return bad('a machine is missing.', form);
  }
  if (mode !== 'list' && name === undefined) {
    return bad('the name of the actor is missing.', form);
  }
  if (args.length > 0) {
    return bad(`"${args[0]}" is not expected here${mode === 'set' ? ' (the start command goes after --)' : ''}.`, form);
  }
  if (mode === 'set' && passthrough.length === 0) {
    return bad('the start command of the actor is missing.', form);
  }
  if (mode !== 'set' && passthrough.length > 0) {
    return bad('only `set` takes a start command.', form);
  }
  return { ok: true, mode, ...(reference === undefined ? {} : { reference }), ...(name === undefined ? {} : { name }), ...(mode === 'set' ? { command: passthrough } : {}) };
}

function changeLines(edit: Extract<ActorEdit, { changed: true }>, where: string): string[] {
  if (edit.after === undefined) {
    return [`- actor "${edit.name}" on ${where} (started ${JSON.stringify(edit.before)}): the messages waiting for it stay blocked until it is defined again`];
  }
  return [
    `${edit.before === undefined ? '+' : '~'} actor "${edit.name}" on ${where} starts: ${JSON.stringify(edit.after)}`,
    ...(edit.before === undefined ? [] : [`    was: ${JSON.stringify(edit.before)}`]),
    '    this program runs on that machine, without a shell, and receives the messages allowed for this actor',
  ];
}

/** The text of a change that did nothing. A removal of an unknown actor is an error, a repeated definition is not. */
function unchanged(edit: Extract<ActorEdit, { changed: false }>, name: string, where: string, list: string): string {
  if (edit.reason === 'not-defined') {
    throw new Error(`the actor "${name}" is not defined on ${where}: nothing to remove, nothing was signed. \`${list}\` shows the actors`);
  }
  return `the actor "${name}" is already defined on ${where} with this command: nothing to change, nothing was signed\n`;
}

export interface ActorOptions {
  mode: Mode;
  name?: string;
  command?: string[];
}

export type ActorResult =
  | { kind: 'listed'; version: number; actors: ActorDefinition[] }
  | { kind: 'unchanged'; reason: 'unchanged' }
  | { kind: 'signed'; version: number; actors: ActorDefinition[]; failed: boolean };

export interface AdminActorOptions extends ActorOptions {
  reference: string;
  out?: string;
  prompt: Prompt;
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn?: (text: string) => void;
  detail?: (text: string) => void;
  now: () => number;
  client?: RelayClient;
  audit?: PolicyAuditWriter;
  distribute?: typeof distributePolicy;
  withSession?: SessionRunner;
}

const changeOf = (o: ActorOptions) => (o.mode === 'set' ? { kind: 'set' as const, name: o.name as string, command: o.command as string[] } : { kind: 'remove' as const, name: o.name as string });

export async function runAdminActor(configDir: string, o: AdminActorOptions): Promise<ActorResult> {
  const base = adminEditBase(configDir, o.reference, o.now(), { deferRemote: o.mode !== 'list' });
  const { pin, network, target, toSelf } = base;
  let { current, source, notes } = base;
  const quoted = `"${target.name}"`;

  if (o.mode === 'list') {
    for (const n of notes) o.say(`${n}\n`);
    o.say(current === undefined ? `No policy is on record for ${quoted}: no actor is known here.\n` : `Actors on ${quoted} (policy version ${current.version}, ${source}):\n${actorLines(current.actors, '  ').join('\n')}\n`);
    return { kind: 'listed', version: current?.version ?? 0, actors: current?.actors ?? [] };
  }
  if (toSelf && network.policyMode === 'local') {
    throw new Error(`this machine manages its own allow list (policy mode local): an admin signature would be refused here. Use \`machine policy actor ${o.mode === 'remove' ? 'rm' : 'set'} ${o.name} ...\` on this machine. Nothing was signed`);
  }
  guardAdminTarget({ configDir, target, toSelf, command: 'machine admin actor', local: '`machine policy actor set <name> -- <program>`', now: o.now(), warn: o.warn ?? o.say });
  let prepared: PreparedBase | undefined;
  if (!toSelf) {
    prepared = await prepareEditBase(configDir, { pin, target }, { withSession: o.withSession, prompt: o.prompt, ask: o.ask, say: o.say, detail: o.detail, now: o.now });
    ({ current, source, notes } = prepared);
  }
  const edit = nextActorBody(current, { target: target.uuid, adminKeyId: pin.adminKeyId, now: o.now(), machineName: target.name }, changeOf(o));
  if (!edit.changed) {
    o.say(unchanged(edit, o.name as string, quoted, `machine admin actor list ${o.reference}`));
    return { kind: 'unchanged', reason: 'unchanged' };
  }
  const access = toSelf ? undefined : adminRelayAccess(configDir, o.client);
  const { body } = edit;
  o.say(`${changeLines(edit, quoted).join('\n')}\n`);
  o.detail?.(`policy of ${quoted} (${target.uuid}): version ${body.baseVersion} -> ${body.version} (edited from ${source})`);
  o.say(`[info] actors need a recent build on ${quoted}: an older one refuses the whole policy (unknown field "actors") and keeps its previous list; if it does, run \`machine cli update\` there\n`);
  for (const n of notes) o.say(`${n}\n`);
  if (prepared?.fromNothing !== undefined) {
    o.say(`${prepared.fromNothing}\n`);
  }
  await confirm(
    { ask: o.ask, say: o.say, warn: o.warn ?? o.say, prompt: o.prompt, now: o.now },
    `${o.mode === 'remove' ? 'Remove' : 'Define'} this actor on ${quoted}: sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `,
    'Nothing was signed or sent',
    `machine admin actor ${o.mode === 'remove' ? 'rm' : 'set'} ${o.reference} ${o.name} ...`,
  );
  const pair = prepared?.pair ?? (await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say)));
  o.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8);
  const sent = await sendSignedPolicy({
    configDir,
    signed,
    previous: current,
    audit: o.audit ?? policyAuditVia({ configDir }),
    target,
    toSelf,
    access,
    adminPrivateKeyPkcs8: pair.privateKeyPkcs8,
    now: o.now,
    detail: o.detail,
    outFile: o.out,
    recordFile: policyPendingFile(configDir, target.uuid),
    ...(o.distribute !== undefined ? { distribute: o.distribute } : {}),
    install: () => installPolicy(configDir, signed, { now: o.now() }),
  });
  o.say(sent.out);
  if (sent.err !== '') {
    (o.warn ?? o.say)(sent.err);
  }
  return { kind: 'signed', version: body.version, actors: body.actors ?? [], failed: sent.failed };
}

/** `machine policy actor`: mode local, the actors of THIS machine, signed with the local policy key and installed here. */
export async function runLocalActor(configDir: string, o: ActorOptions & LocalIo): Promise<ActorResult> {
  const self = exportMachineInfo(configDir);
  const mode = readPolicyMode(configDir);
  const network = loadNetwork(configDir, o.now());
  if (o.mode === 'list') {
    o.say(`Actors on this machine "${self.name}"${network.policy === undefined ? ': no policy is installed' : ` (policy version ${network.policy.version})`}:\n${actorLines(network.policy?.actors, '  ').join('\n')}\n`);
    return { kind: 'listed', version: network.policy?.version ?? 0, actors: network.policy?.actors ?? [] };
  }
  if (mode.mode !== 'local') {
    throw new Error(`the allow list of this machine is managed by the admin: run \`machine admin actor ${o.mode === 'remove' ? 'rm' : 'set'} ${self.name} ${o.name} ...\` on the admin machine, or take the list over with \`machine policy local enable\`. Nothing was signed`);
  }
  const state = activePolicyState(configDir);
  const current: PolicyBody | undefined =
    network.policy ?? (state.version > 0 ? { v: 1, target: self.uuid, version: state.version, baseVersion: state.version - 1, adminKeyId: mode.localKeyId, issuedAt: 0, notBefore: 0, notAfter: 0, defaults: [], peers: {} } : undefined);
  const edit = nextActorBody(current, { target: self.uuid, adminKeyId: mode.localKeyId, now: o.now(), machineName: self.name, windowSeconds: DEFAULT_APPLY_WINDOW_SECONDS }, changeOf(o));
  if (!edit.changed) {
    o.say(unchanged(edit, o.name as string, 'this machine', 'machine policy actor list'));
    return { kind: 'unchanged', reason: 'unchanged' };
  }
  const { body } = edit;
  o.say(`${changeLines(edit, 'this machine').join('\n')}\n`);
  await confirm(o, `${o.mode === 'remove' ? 'Remove' : 'Define'} this actor: sign policy version ${body.version} with the local policy key and install it? [y/N] `, 'Nothing was signed or installed', `machine policy actor ${o.mode === 'remove' ? 'rm' : 'set'} ${o.name} ...`);
  const pair = await withPassphraseRetry(() => unlockLocalKey(configDir, mode.localPublicKey, o.prompt), (line) => o.say(`${line}\n`));
  o.say('Signing...\n');
  installPolicy(configDir, signPolicy(body, pair.privateKeyPkcs8, 'local'), { now: o.now() });
  o.say('[ok] installed on this machine; the daemon applies it within seconds\n');
  return { kind: 'signed', version: body.version, actors: body.actors ?? [], failed: false };
}
