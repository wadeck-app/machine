import {
  assertPolicyBody,
  checkPolicySize,
  DEFAULT_APPLY_WINDOW_SECONDS,
  entryText,
  getErrorMessage,
  nextActorBody,
  nextPolicyBody,
  nextPolicyBodyRemoveMany,
  type PolicyBody,
  type PolicyEntry,
  type Shell,
  signPolicy,
  TEST_ACTOR_COMMAND,
} from '@wadeck-app/machine-core';
import type { Prompt } from './admin.js';
import { adminEditBase, chooseTargetShell, policyPendingFile, ShellChoiceError, type AdminEditBase } from './adminAllow.js';
import { entryLine } from './allowText.js';
import { EXIT } from './cliTypes.js';
import { confirmYes, ConfirmRefusedError } from './confirmYes.js';
import { adminRelayAccess, type distributePolicy } from './distribute.js';
import { readVerifiedBase, type SessionRunner } from './editBase.js';
import { clockText } from './humanTime.js';
import { exportMachineInfo, installPolicy, loadNetwork } from './network.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { policyAuditVia, type PolicyAuditWriter } from './policyAuditCli.js';
import { readPendingPolicy } from './policyRecord.js';
import { sendSignedPolicy } from './policySend.js';
import { PromptTimeoutError } from './prompt.js';

// `machine admin actor test-setup <machine>... [--remove]` (MACH-331): the test actor and ONE test message on several machines, with one unlock, one review and one question.
// A policy signed earlier and never confirmed by its machine is not lost: the new version is built on ITS content, on top of the version the machine really holds, so that one
// document is enough (whichever of the two arrives first, the other is refused, and running the command again converges).

export const TEST_ACTOR_NAME = 'machine-test';
export const TEST_MESSAGE = 'test message';

export interface ActorTestOptions {
  machines: string[];
  remove: boolean;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn: (text: string) => void;
  detail?: ((text: string) => void) | undefined;
  /** Epoch seconds. */
  now: () => number;
  sessionFor: (reference: string) => SessionRunner;
  audit?: PolicyAuditWriter;
  /** Tests only: replaces the delivery of a signed policy. */
  distribute?: typeof distributePolicy;
}

export interface ActorTestMachine {
  name: string;
  uuid: string;
  state: 'installed' | 'queued' | 'unchanged' | 'skipped' | 'failed';
  version?: number;
  cause?: string;
  /** The machine manages its own list: not a failure of this command. */
  byDesign?: true;
}

export interface ActorTestResult {
  kind: 'actor-test-setup';
  remove: boolean;
  machines: ActorTestMachine[];
}

type Plan =
  | { kind: 'skip'; cause: string; byDesign?: true }
  | { kind: 'unchanged' }
  | { kind: 'change'; installed: PolicyBody | undefined; start: PolicyBody | undefined; body: PolicyBody; pending: PolicyBody | undefined; notes: string[] };

interface Row {
  reference: string;
  base: AdminEditBase;
  plan?: Plan;
}

const entriesOf = (body: PolicyBody | undefined, peer: string | undefined): PolicyEntry[] => (peer === undefined ? (body?.defaults ?? []) : (body?.peers[peer] ?? []));

/** Every difference between two bodies, as lines: all that a signature of `after` changes on a machine that holds `before`. */
function diffLines(before: PolicyBody | undefined, after: PolicyBody, nameOf: (uuid: string) => string, now: number): string[] {
  const lines: string[] = [];
  const diff = <T>(old: readonly T[], next: readonly T[], show: (item: T) => string): void => {
    const had = new Set(old.map((i) => JSON.stringify(i)));
    const has = new Set(next.map((i) => JSON.stringify(i)));
    lines.push(...old.filter((i) => !has.has(JSON.stringify(i))).map((i) => `- ${show(i)}`), ...next.filter((i) => !had.has(JSON.stringify(i))).map((i) => `+ ${show(i)}`));
  };
  diff(before?.actors ?? [], after.actors ?? [], (a) => `actor "${a.name}" starts ${JSON.stringify(a.command)}`);
  diff(entriesOf(before, undefined), after.defaults, (e) => `entry (default list): ${entryLine(e, now)}`);
  for (const peer of new Set([...Object.keys(before?.peers ?? {}), ...Object.keys(after.peers)])) {
    const own = `own list for ${nameOf(peer)}`;
    if (before?.peers[peer] === undefined) {
      lines.push(`+ ${own} (it replaces the default list for that machine)`);
    }
    if (after.peers[peer] === undefined) {
      lines.push(`- ${own} (the default list applies to it again)`);
    }
    diff(entriesOf(before, peer), entriesOf(after, peer), (e) => `entry (${own}): ${entryLine(e, now)}`);
  }
  diff(before?.aliases ?? [], after.aliases ?? [], (a) => `command alias <@${a.name}> = ${a.text}`);
  diff(before?.deny ?? [], after.deny ?? [], (d) => `block ${JSON.stringify(d)}`);
  const shown = new Set(['v', 'target', 'version', 'baseVersion', 'adminKeyId', 'issuedAt', 'notBefore', 'notAfter', 'defaults', 'peers', 'actors', 'aliases', 'deny']);
  const fields = (body: object): Map<string, string> => new Map(Object.entries(body).map(([key, value]) => [key, JSON.stringify(value)]));
  const old = fields(before ?? {});
  const next = fields(after);
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    if (!shown.has(key) && old.get(key) !== next.get(key)) {
      lines.push(`~ ${key}: ${old.get(key) ?? 'none'} -> ${next.get(key) ?? 'none'}`);
    }
  }
  return lines;
}

/** The entry of the test message. The shell of a message entry is never run: it only has to be one the platform of the target accepts, and `ps` is accepted on all. */
function testEntry(configDir: string, row: Row, notes: string[]): PolicyEntry {
  const { target, toSelf } = row.base;
  let shell: Shell;
  try {
    shell = chooseTargetShell(configDir, { verb: 'allow', reference: row.reference, say: () => undefined }, target, toSelf);
  } catch (e) {
    if (!(e instanceof ShellChoiceError)) {
      throw e;
    }
    shell = 'ps';
    notes.push(`the platform of ${target.name} is not known here: the entry is written with shell ps, which every platform accepts for a message (a message is never run in a shell)`);
  }
  return { shell, command: TEST_MESSAGE, actor: TEST_ACTOR_NAME };
}

function planOf(configDir: string, row: Row, installed: PolicyBody | undefined, pending: PolicyBody | undefined, remove: boolean, self: string, now: number): Plan {
  const { target, pin } = row.base;
  if (pending !== undefined && 'resets' in pending) {
    return { kind: 'skip', cause: `the pending v${pending.version} of ${target.name} repairs its policy store and cannot be built on: send it first with \`machine admin resend --policy ${policyPendingFile(configDir, target.uuid)}\`` };
  }
  const version = installed?.version ?? 0;
  const start = pending === undefined ? installed : { ...pending, version, baseVersion: Math.max(version - 1, 0) };
  const ctx = { target: target.uuid, adminKeyId: pin.adminKeyId, now, machineName: target.name };
  const notes: string[] = [];
  let body = start;
  if (remove) {
    const lists: Array<string | undefined> = [undefined, ...Object.keys(body?.peers ?? {})];
    const refs = lists.flatMap((peer) => entriesOf(body, peer).flatMap((e, i) => (e.actor === TEST_ACTOR_NAME ? [{ index: i + 1, shell: e.shell, text: entryText(e), ...(peer === undefined ? {} : { peer }) }] : [])));
    if (refs.length > 0) {
      body = nextPolicyBodyRemoveMany(body, ctx, refs).body;
    }
    const edit = nextActorBody(body, ctx, { kind: 'remove', name: TEST_ACTOR_NAME });
    if (edit.changed) {
      body = edit.body;
    }
  } else {
    const actor = nextActorBody(body, ctx, { kind: 'set', name: TEST_ACTOR_NAME, command: [TEST_ACTOR_COMMAND] });
    if (actor.changed) {
      body = actor.body;
    }
    const entry = testEntry(configDir, row, notes);
    // A list of its own for this machine replaces the default list: the message of this machine needs the entry there too.
    for (const peer of [undefined, ...(body?.peers[self] === undefined ? [] : [self])]) {
      if (entriesOf(body, peer).some((e) => e.actor === TEST_ACTOR_NAME && entryText(e) === TEST_MESSAGE)) {
        continue;
      }
      const edit = nextPolicyBody(body, ctx, { kind: 'allow', entry, ...(peer === undefined ? {} : { peer }) });
      if (edit.changed) {
        body = edit.body;
      }
    }
  }
  if (body === undefined || (pending === undefined && body === start)) {
    return { kind: 'unchanged' };
  }
  const next: PolicyBody = { ...body, version: version + 1, baseVersion: version, adminKeyId: pin.adminKeyId, issuedAt: now, notBefore: now, notAfter: now + DEFAULT_APPLY_WINDOW_SECONDS };
  assertPolicyBody(next);
  const size = checkPolicySize(next, target.name);
  if (size.over) {
    return { kind: 'skip', cause: size.error as string };
  }
  return { kind: 'change', installed, start, body: next, pending, notes };
}

function reviewLines(row: Row, now: number): string[] {
  const name = row.base.target.name;
  const plan = row.plan as Plan;
  if (plan.kind === 'skip') {
    return [`${name}  NOT signed: ${plan.cause}`];
  }
  if (plan.kind === 'unchanged') {
    return [`${name}  nothing to sign`];
  }
  const { installed, start, body, pending, notes } = plan;
  const nameOf = row.base.nameOf;
  const added = diffLines(pending === undefined ? installed : start, body, nameOf, now).map((l) => `  ${l}`);
  const carried = pending === undefined ? [] : diffLines(installed, start as PolicyBody, nameOf, now);
  return [
    `${name}  sign policy version ${body.baseVersion} -> ${body.version}${installed === undefined ? ' (the machine has no policy yet)' : ''}`,
    ...(pending === undefined
      ? []
      : [`  [warn] also holds what was signed earlier as v${pending.version} and never confirmed by ${name} (signed ${clockText(pending.issuedAt, now)}); this signature replaces it:`, ...(carried.length === 0 ? ['    (no difference with what the machine holds)'] : carried.map((l) => `    ${l}`)), '  added by this command:']),
    ...(added.length === 0 ? ['  (no change)'] : added),
    ...notes.map((n) => `  [info] ${n}`),
  ];
}

export async function actorTestSetup(configDir: string, o: ActorTestOptions): Promise<ActorTestResult> {
  const self = exportMachineInfo(configDir);
  const rows: Row[] = [...new Set(o.machines)].map((reference) => ({ reference, base: adminEditBase(configDir, reference, o.now(), { deferRemote: true }) }));
  const verb = `machine admin actor test-setup`;
  const flag = o.remove ? ' --remove' : '';

  o.warn('The admin passphrase is asked once: it reads the policy of each machine (nothing is run or changed there) and signs the changes you confirm below.\n');
  const key = (await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.warn))).privateKeyPkcs8;
  for (const row of rows) {
    const { base } = row;
    const { target, toSelf, pin } = base;
    if (toSelf && base.network.policyMode === 'local') {
      row.plan = { kind: 'skip', cause: `${target.name} (this machine) manages its own allow list (policy mode local): use \`machine policy actor\` on it`, byDesign: true };
      continue;
    }
    try {
      let installed = base.current;
      if (!toSelf) {
        o.say(`[info] reading ${target.name}... (a sleeping machine is woken first, this can take a while)\n`);
        const fetched = await readVerifiedBase(configDir, { pin, target }, { withSession: o.sessionFor(row.reference), key, now: o.now });
        if (!fetched.ok) {
          const held = readPendingPolicy(configDir, target.uuid, pin.adminPublicKey);
          row.plan = {
            kind: 'skip',
            cause: `${fetched.cause}: ${fetched.fix}${held === undefined ? '' : `; its pending v${held.body.version} is untouched`}`,
            ...(fetched.reason === 'mode-local' ? { byDesign: true as const } : {}),
          };
          continue;
        }
        installed = fetched.base?.body;
        for (const w of fetched.warnings) o.say(`${w}\n`);
      }
      // Read AFTER the machine: what it already covers is cleared by the read, what is left is newer than what it holds.
      const pending = toSelf ? undefined : readPendingPolicy(configDir, target.uuid, pin.adminPublicKey)?.body;
      row.plan = planOf(configDir, row, installed, pending, o.remove, self.uuid, o.now());
    } catch (e) {
      row.plan = { kind: 'skip', cause: getErrorMessage(e) };
    }
  }

  o.say(`${o.remove ? 'Remove' : 'Set up'} the test actor "${TEST_ACTOR_NAME}" on ${rows.map((r) => r.base.target.name).join(', ')}\n`);
  if (!o.remove) {
    o.say(`  It is built into machine: it answers "claim" then "applied" to a message, writes nothing, and runs without a shell.\n  It allows exactly one message, "${TEST_MESSAGE}", with no stdin, permanent until --remove. Each machine needs a build that has it (\`machine cli update\`).\n`);
  }
  for (const row of rows) o.say(`${reviewLines(row, o.now()).join('\n')}\n`);
  if (!o.remove) {
    const named = new Set(rows.map((r) => r.base.target.uuid));
    const all = [{ uuid: self.uuid, name: self.name }, ...loadNetwork(configDir, o.now()).directory.machines()];
    const others = all.filter((m) => !named.has(m.uuid)).map((m) => m.name);
    if (others.length > 0) {
      o.warn(`[warn] not named: ${others.join(', ')}. A message goes to EVERY machine: one that does not allow it can make \`machine distribute\` refuse it, or keeps it blocked in its queue. To include them: ${verb} ${all.map((m) => m.name).join(' ')}\n`);
    }
  }

  const changes = rows.filter((r) => r.plan?.kind === 'change');
  if (changes.length > 0) {
    o.say('[info] Do not press Enter yet: the question comes next.\n');
    let confirmed: boolean;
    try {
      confirmed = await confirmYes(o.ask, `Sign ${changes.length} ${changes.length === 1 ? 'policy and send it' : 'policies (one per machine marked "sign" above) and send them'}? [y/N] `);
    } catch (e) {
      if (e instanceof PromptTimeoutError || e instanceof ConfirmRefusedError) {
        throw e;
      }
      throw new Error(`no terminal to confirm: run \`${verb}\` in a terminal window. Nothing was signed`);
    }
    if (!confirmed) {
      throw new Error('not confirmed: you answered n. Nothing was signed or sent');
    }
    o.say('Signing...\n');
  }

  const access = changes.length === 0 ? undefined : adminRelayAccess(configDir, undefined);
  const machines: ActorTestMachine[] = [];
  for (const row of rows) {
    const { target, toSelf } = row.base;
    const plan = row.plan as Plan;
    const named = { name: target.name, uuid: target.uuid };
    if (plan.kind !== 'change') {
      machines.push(plan.kind === 'unchanged' ? { ...named, state: 'unchanged' } : { ...named, state: 'skipped', cause: plan.cause, ...(plan.byDesign === true ? { byDesign: true as const } : {}) });
      continue;
    }
    const version = plan.body.version;
    try {
      const signed = signPolicy(plan.body, key);
      const sent = await sendSignedPolicy({
        configDir,
        signed,
        previous: plan.installed,
        audit: o.audit ?? policyAuditVia({ configDir }),
        target,
        toSelf,
        access: toSelf ? undefined : access,
        adminPrivateKeyPkcs8: key,
        now: o.now,
        detail: o.detail,
        recordFile: policyPendingFile(configDir, target.uuid),
        ...(o.distribute !== undefined ? { distribute: o.distribute } : {}),
        install: () => installPolicy(configDir, signed, { now: o.now() }),
      });
      o.say(sent.out);
      if (sent.err !== '') {
        o.warn(sent.err);
      }
      const state = sent.failed || sent.delivery === 'file' ? 'failed' : sent.delivery === 'inbox' || sent.delivery === 'offline' ? 'queued' : 'installed';
      machines.push({ ...named, state, version, ...(state === 'failed' ? { cause: sent.err.trim() || 'the policy could not be sent (no way to reach the machine)' } : {}) });
    } catch (e) {
      machines.push({ ...named, state: 'failed', version, cause: getErrorMessage(e) });
    }
  }

  for (const m of machines) {
    if (m.state === 'installed') {
      o.say(`[ok] ${m.name}: policy v${m.version} installed\n`);
    } else if (m.state === 'unchanged') {
      o.say(`[ok] ${m.name}: ${o.remove ? 'no test actor there' : 'already set up'}, nothing signed\n`);
    } else if (m.state === 'queued') {
      o.say(`[info] ${m.name}: policy v${m.version} signed, PENDING: it installs when the machine takes it\n`);
    } else if (m.state === 'failed') {
      o.warn(`[fail] ${m.name}: policy v${m.version} signed but NOT installed (pending): ${m.cause}\n`);
    } else {
      o.warn(`[fail] ${m.name}: nothing signed: ${m.cause}\n`);
    }
  }
  const retry = machines.filter((m) => m.state === 'failed' || (m.state === 'skipped' && m.byDesign !== true)).map((m) => m.name);
  if (retry.length > 0) {
    o.warn(`Retry, once ${retry.join(', ')} ${retry.length === 1 ? 'is' : 'are'} fixed or awake: ${verb} ${retry.join(' ')}${flag}\n`);
  } else if (!o.remove) {
    o.say(`Send the test message: machine distribute --actor ${TEST_ACTOR_NAME} -- ${TEST_MESSAGE}\nRemove it afterwards: ${verb} ${rows.map((r) => r.base.target.name).join(' ')} --remove\n`);
  }
  return { kind: 'actor-test-setup', remove: o.remove, machines };
}

/** 0 when every machine is installed, waiting, unchanged or left out by design. */
export const actorTestExit = (result: ActorTestResult): number => (result.machines.every((m) => m.state !== 'failed' && (m.state !== 'skipped' || m.byDesign === true)) ? EXIT.ok : EXIT.failure);
