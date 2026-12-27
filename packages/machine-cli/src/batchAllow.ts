// `machine batch-allow <machine> --manifest <file|-> [--check | --status | --ttl <10m..7d> --why <text> --wait <duration>]` and
// `machine batch-allow <machine> --withdraw <set-id>` (allow-set-request.md, slice 1: the caller to target path).
//
// --check is OFFLINE: it validates a manifest and prints a summary (no connection, no daemon, no key, no configuration directory needed, nothing written).
// Without it the command SENDS the set to the target (frames allow-set-request / allow-set-ack / allow-set-withdraw), prints what the target answered, and
// names the next step. A set grants NOTHING: only an admin-signed allow list adds an entry. The admin side of sets (`machine requests` block,
// `machine admin allow-set`) exists since slice 2; the Requests page card is NOT built, and the output says so (it never implies a page can sign a set).

import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import {
  ALLOW_SET_TTL,
  allowSetDigest,
  dropSentSet,
  markSentSetDelivered,
  recordSentSet,
  describeSeconds,
  MANIFEST_MAX_BYTES,
  SHELLS,
  formatManifestError,
  formatManifestSummary,
  isInForce,
  manifestSizeError,
  parseManifest,
  parseSetWhy,
  parseTtl,
  parseWait,
  printable,
  resolveRunShell,
  shortDigest,
  summarizeManifest,
  INPUT_MAX_BYTES_CEILING,
  type AllowSetAck,
  type AllowSetEntryResult,
  type Manifest,
  type ManifestError,
  type Shell,
} from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import { allowSetOnPeer, type AllowSetCall } from './allowSetSend.js';
import { transactSentSets } from './sentSetsStore.js';
import { connectionOf, makeWakeEnv, pinnedOf, resolveTrustedPeer, stderrSinks, targetFor, wakeSettingsFor } from './cliWake.js';
import { msysGuard } from './msysGuard.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { EXIT, type CommandContext, type UsageProblem } from './cliTypes.js';
import { arityProblem, problem, unknownShellProblem, usageFail as printUsage } from './usageFail.js';
import { describeAddress } from './peerAddresses.js';
import { readProcessStdin } from './stdinSource.js';
import { connectWithWake } from './wakeConnect.js';

/** `--wait` ends (the poll is every 5 s, a progress line every 30 s, on stderr). 0 is only for every entry allowed. 5: the owner denied the set. 4: the owner decided and some entries are not allowed, or time is up with some allowed. */
export const BATCH_EXIT = { partial: 4, denied: 5, expired: 6, withdrawn: 7, waiting: 8 } as const;
export const BATCH_POLL_MS = 5000;
export const BATCH_PROGRESS_MS = 30_000;

/** Said by every output that leaves a set waiting: where the owner decides it. */
export const ADMIN_VIEW = 'the owner decides it on the Requests page of the admin machine, or with `machine requests <machine>` (lists the set) and `machine admin allow-set <machine> <set-id> --entries <numbers> | --all-entries | --deny`; but when <machine> manages its own allow list (policy mode local) the owner decides it on <machine> itself: `machine requests` there lists the set with the commands that work there (`machine policy allow-set`, `machine policy deny-set`)';

type ManifestText = { ok: true; text: string } | { ok: false; kind: 'usage'; message: string; fix: string; detail?: string } | { ok: false; kind: 'invalid'; message: string; errors?: ManifestError[] };

const invalid = (error: ManifestError): ManifestText => ({ ok: false, kind: 'invalid', message: error.message, errors: [error] });

function decode(bytes: Buffer): ManifestText {
  try {
    // ignoreBOM: a byte order mark stays in the text, so that the validator names it (the default would drop it silently).
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return invalid({ field: 'manifest', message: 'the manifest is not valid UTF-8 text', fix: 'write the JSON as UTF-8 (the tool must print UTF-8 on stdout; PowerShell: [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false))' });
  }
}

export async function readManifest(source: string, io: CommandContext['io'], flag = '--manifest'): Promise<ManifestText> {
  if (source === '-') {
    // A terminal has no manifest to give: say so instead of waiting for typed input. An injected reader (tests) is never a terminal unless said.
    const tty = io.stdinIsTty ?? (io.readStdin === undefined && process.stdin.isTTY === true);
    if (tty) {
      return { ok: false, kind: 'usage', message: `${flag} - reads the standard input of this command, but it is a terminal.`, fix: '<tool> remote manifest | machine batch-allow <machine> --manifest - --check', detail: 'pipe the manifest, or give a file with --manifest manifest.json' };
    }
    const bytes = await (io.readStdin ?? readProcessStdin)();
    if (bytes.length > MANIFEST_MAX_BYTES) {
      return invalid(manifestSizeError(bytes.length, bytes.length > INPUT_MAX_BYTES_CEILING));
    }
    return decode(bytes);
  }
  let size: number;
  try {
    const stat = statSync(source);
    if (!stat.isFile()) {
      return { ok: false, kind: 'usage', message: `${flag} ${source}: it is not a file.`, fix: 'machine batch-allow <machine> --manifest manifest.json --check', detail: 'give a file, or - for the standard input' };
    }
    size = stat.size;
  } catch (e) {
    return { ok: false, kind: 'usage', message: `${flag} ${source}: cannot read the file (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`, fix: '<tool> remote manifest | machine batch-allow <machine> --manifest - --check', detail: 'check the path, or pipe the manifest with --manifest -' };
  }
  // The size is known before the read: a file of any size never fills the memory of this command.
  if (size > MANIFEST_MAX_BYTES) {
    return invalid(manifestSizeError(size));
  }
  try {
    return decode(readFileSync(source));
  } catch (e) {
    return { ok: false, kind: 'usage', message: `${flag} ${source}: cannot read the file (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`, fix: '<tool> remote manifest | machine batch-allow <machine> --manifest - --check' };
  }
}

/** The exit code a `--wait` ends with, or undefined while it goes on. Pure. */
export function waitEnd(ack: Pick<AllowSetAck, 'state' | 'entries'>, timeUp: boolean): number | undefined {
  if (ack.state === 'granted' || ack.entries.every((e) => isInForce(e.state))) {
    return EXIT.ok;
  }
  if (ack.state === 'withdrawn') {
    return BATCH_EXIT.withdrawn;
  }
  if (ack.state === 'expired') {
    return BATCH_EXIT.expired;
  }
  if (ack.state === 'denied') {
    return BATCH_EXIT.denied;
  }
  // The owner decided every entry (allowed or declined) and some are not allowed: nothing more will come, so the wait ends now.
  if (!ack.entries.some((e) => UNDECIDED.includes(e.state)) && ack.entries.some((e) => isInForce(e.state))) {
    return BATCH_EXIT.partial;
  }
  if (!timeUp) {
    return undefined;
  }
  return ack.entries.some((e) => isInForce(e.state)) ? BATCH_EXIT.partial : BATCH_EXIT.waiting;
}

/** The entry states that still wait for the owner. */
const UNDECIDED: readonly string[] = ['waiting', 'renew-needed', 'different'];

const SET_ID = /^[0-9a-f][0-9a-f-]{7,35}$/;
const stamp = (epoch: number): string => `${new Date(epoch * 1000).toISOString().slice(0, 16).replace('T', ' ')}Z`;

interface Row {
  index: number;
  id?: string;
  shell?: Shell;
  text?: string;
  state: string;
  note?: string;
  /** The full line an alias entry stands for, as the TARGET computed it from its signed table (#377). */
  expanded?: string;
  /** The aliases of the entry that this manifest only PROPOSES: the target does not define them yet (#388). */
  proposed?: string[];
}

/** A definition the manifest proposes that at least one entry uses on the target, with the entries that use it. */
interface ProposedDefinition {
  name: string;
  text: string;
  usedBy: number[];
}

/** The definitions the TARGET reported as proposed (an alias it lacks), in full from the manifest sent, with the entries that use them. The target decides what is proposed: a same-text definition is not. */
function proposedOf(rows: readonly Row[], manifest: Manifest | undefined): ProposedDefinition[] {
  return (manifest?.aliases ?? []).flatMap((a) => {
    const usedBy = rows.filter((r) => r.proposed?.includes(a.name) === true).map((r) => r.index);
    return usedBy.length === 0 ? [] : [{ name: a.name, text: printable(a.text, 512), usedBy }];
  });
}

function rowsOf(ack: AllowSetAck, manifest: Manifest | undefined): Row[] {
  return ack.entries.map((e: AllowSetEntryResult): Row => {
    const local = manifest?.entries.find((m) => m.index === e.index);
    return { index: e.index, ...(local === undefined ? {} : { id: local.id, shell: local.shell, text: local.text }), state: e.state, ...(e.note === undefined ? {} : { note: printable(e.note, 300) }), ...(e.expanded === undefined ? {} : { expanded: printable(e.expanded, 2048) }), ...(e.proposed === undefined ? {} : { proposed: e.proposed.map((n) => printable(n, 32)) }) };
  });
}

/** Everything a person needs to read next, in one place. */
export function nextStep(machine: string, ack: AllowSetAck): string {
  if (ack.state === 'granted') {
    return 'every command is allowed: nothing more to do';
  }
  if (ack.state === 'denied') {
    return `the owner of ${machine} denied the set${ack.reason === undefined ? ' (no reason given)' : `: ${printable(ack.reason, 200)}`}; nothing was allowed by it. Change what you ask, then send the manifest again`;
  }
  if (ack.state === 'withdrawn') {
    return `the set was withdrawn: nothing is asked of the owner of ${machine} any more; send the manifest again to ask again`;
  }
  // The entries are read from the CURRENT policy: a set can expire undecided while its commands were allowed by another decision since.
  if (ack.state === 'expired' && ack.entries.length > 0 && ack.entries.every((e) => isInForce(e.state))) {
    return `the set expired on ${machine} without a decision of its own, but all ${ack.entries.length} commands are allowed there now (by another decision of its owner): nothing more to do`;
  }
  if (ack.state === 'expired') {
    return `the set expired on ${machine} without a decision: send the manifest again (\`machine batch-allow ${machine} --manifest <file|-> [--ttl <10m..7d>]\`)`;
  }
  const waiting = ack.entries.filter((e) => UNDECIDED.includes(e.state)).length;
  if (waiting === 0) {
    const declined = ack.entries.filter((e) => e.state === 'declined').length;
    return `the owner of ${machine} decided: ${ack.entries.filter((e) => isInForce(e.state)).length} allowed, ${declined} declined${ack.entries.some((e) => e.state === 'refused') ? ', some can never be allowed (see the notes)' : ''}. Nothing more will change; send the manifest again to ask for the declined ones`;
  }
  return `ask the owner of ${machine} to decide the ${waiting} waiting ${waiting === 1 ? 'command' : 'commands'}: ${ADMIN_VIEW.replace(/<machine>/g, machine)}`;
}

/** A message of the core that ends without a full stop: the cause line of a usage error. */
// A command a manifest holds with the Git for Windows folder in it was rewritten by Git Bash somewhere before the file: the owner would be asked to sign it.
// Refused before anything is resolved or sent (the first entry says why), unless --allow-msys-paths; then each one is a warning.
function msysOfManifest(ctx: CommandContext, machine: string, manifest: Manifest): number | undefined {
  for (const e of manifest.entries) {
    const guard = msysGuard(e.text, { verb: 'batch-allow', reference: machine, acknowledged: ctx.args.allowMsysPaths === true });
    if (guard.kind === 'refuse') {
      return ctx.out.fail(`entry ${e.index} (${e.id}): ${guard.cause}`, guard.fix, EXIT.usage);
    }
    if (guard.kind === 'warn') {
      ctx.io.stderr(`entry ${e.index} (${e.id}): ${guard.text}`);
    }
  }
  return undefined;
}

const sentence = (message: string): string => message.replace(/\.?$/, '.');

export async function runBatchAllow(ctx: CommandContext): Promise<number> {
  const { args, rest, io } = ctx;
  const bad = (p: UsageProblem): number => printUsage(ctx, p);
  const machine = rest[0];
  if (machine === undefined) {
    return bad(problem('`machine batch-allow` needs the machine the set is for, even with --check.', 'machine batch-allow <machine> --manifest <file|-> --check', 'the command line is the one of the real call: `machine batch-allow <machine> --manifest <file|-> [--check | --status]` or `machine batch-allow <machine> --withdraw <set-id>`'));
  }
  if (rest.length > 1) {
    return bad(arityProblem('batch-allow', '<machine> --manifest <file|->', undefined, rest[1], 'give the machine, then options (the manifest is --manifest <file|->)'));
  }
  const withdrawing = args.withdraw !== undefined;
  if (args.manifest === undefined && !withdrawing) {
    return bad(problem('`machine batch-allow` needs --manifest <file|-> or --withdraw <set-id>.', `machine batch-allow ${machine} --manifest <file|-> --check`, 'the manifest is the JSON document a tool prints (`<tool> remote manifest | machine batch-allow <machine> --manifest - --check`)'));
  }
  // The command line of this call up to its source: the manifest, or the set to withdraw.
  const base = `machine batch-allow ${machine} ${withdrawing ? `--withdraw ${args.withdraw}` : `--manifest ${args.manifest}`}`;
  if (args.shell !== undefined && !(SHELLS as readonly string[]).includes(args.shell)) {
    return bad(unknownShellProblem(args.shell, base));
  }
  // Contradictions are named, never resolved silently.
  if (args.check) {
    const used = [args.batchStatus === true && '--status', withdrawing && '--withdraw', args.ttl !== undefined && '--ttl', args.wait !== undefined && '--wait', args.why !== undefined && '--why', args.address !== undefined && '--address', args.wake && '--wake', args.noWake && '--no-wake'].filter((x): x is string => typeof x === 'string');
    if (used.length > 0) {
      return bad(problem(`--check validates the manifest OFFLINE: ${used.join(', ')} ${used.length === 1 ? 'talks' : 'talk'} to the target.`, `${base} --check`, `--check connects to nothing and sends nothing: remove ${used.length === 1 ? 'it' : 'them'}, or remove --check to send the set`));
    }
  } else if (withdrawing) {
    const used = [args.manifest !== undefined && '--manifest', args.batchStatus === true && '--status', args.ttl !== undefined && '--ttl', args.why !== undefined && '--why', args.wait !== undefined && '--wait', args.shell !== undefined && '--shell'].filter((x): x is string => typeof x === 'string');
    if (used.length > 0) {
      return bad(problem(`--withdraw <set-id> only needs the machine and the id: remove ${used.join(', ')}.`, base, 'the set is the one the target stored'));
    }
    if (!SET_ID.test(args.withdraw as string)) {
      return bad(problem(`--withdraw ${JSON.stringify(printable(args.withdraw as string, 40))} is not a set id.`, `machine batch-allow ${machine} --withdraw <set-id>`, 'use the id printed when the set was sent (36 characters, or its first 8 or more)'));
    }
  } else if (args.batchStatus === true && (args.ttl !== undefined || args.why !== undefined)) {
    return bad(problem('--status only READS the state of a set that was sent: --ttl and --why belong to the call that sends it.', `${base} --status`));
  }
  let ttl: number = ALLOW_SET_TTL.defaultSeconds;
  if (args.ttl !== undefined) {
    const parsed = parseTtl(args.ttl);
    if (!parsed.ok) {
      return bad(problem(sentence(parsed.message), `${base} --ttl 24h`));
    }
    ttl = parsed.seconds;
  }
  let why: string | undefined;
  if (args.why !== undefined) {
    const parsed = parseSetWhy(args.why);
    if (!parsed.ok) {
      return bad(problem(sentence(parsed.message), `${base} --why "<reason>"`));
    }
    why = parsed.why;
  }
  let waitSeconds: number | undefined;
  if (args.wait !== undefined) {
    try {
      waitSeconds = parseWait(args.wait);
    } catch (e) {
      return bad(problem(sentence((e as Error).message), `${base} --wait 10m`));
    }
  }
  if (args.check) {
    return await runCheck(ctx, machine);
  }
  return await runSend(ctx, machine, { ttl, why, waitSeconds });
}

async function runCheck(ctx: CommandContext, machine: string): Promise<number> {
  const { args, io } = ctx;
  const chosen = resolveRunShell({ explicit: args.shell, platform: process.platform });
  const source = chosen.source === 'explicit' ? 'flag' : 'assumed';
  const read = await readManifest(args.manifest as string, io);
  if (!read.ok && read.kind === 'usage') {
    return printUsage(ctx, problem(read.message, read.fix.replaceAll('<machine>', machine), read.detail));
  }
  const result = read.ok ? parseManifest(read.text, chosen.shell) : { ok: false as const, errors: read.errors ?? [] };
  if (!result.ok) {
    if (args.json) {
      io.stdout(`${JSON.stringify({ v: 1, valid: false, errors: result.errors }, null, 2)}\n`);
    }
    io.stderr(`[fail] manifest not valid: ${result.errors.length} ${result.errors.length === 1 ? 'problem' : 'problems'}\n${result.errors.map((e) => `  - ${formatManifestError(e)}\n`).join('')}`);
    return EXIT.failure;
  }
  const msysRefusal = msysOfManifest(ctx, machine, result.manifest);
  if (msysRefusal !== undefined) {
    return msysRefusal;
  }
  const summary = summarizeManifest(result.manifest);
  if (args.json) {
    io.stdout(`${JSON.stringify({ v: 1, valid: true, machine, shell: { value: chosen.shell, source }, summary }, null, 2)}\n`);
    return EXIT.ok;
  }
  const aliasCount = summary.items.filter((i) => i.aliases !== undefined).length;
  const n = aliasCount;
  const shellWhy = source === 'flag' ? '--shell' : `assumed: default of this machine, for this offline check only; --shell overrides; a real send never assumes it: give --shell <cmd|ps|bash|sh> or set the default of ${machine} once with \`machine peer connect ${machine} --shell <shell>\``;
  io.stdout(
    [
      `[ok] manifest valid: ${summary.entries} ${summary.entries === 1 ? 'entry' : 'entries'}`,
      formatManifestSummary(summary).trimEnd(),
      ...(aliasCount > 0 ? [`[info] ${aliasCount} ${aliasCount === 1 ? 'entry names' : 'entries name'} a command alias <@name>: only its shape was checked here, the alias table of ${machine} is not known offline. To see what ${n === 1 ? 'it stands' : 'they stand'} for, run \`machine batch-allow ${machine} --manifest ${args.manifest === '-' ? '<file>' : args.manifest} --status\`: ${machine} answers the full line of each and creates nothing (an unknown alias is refused there with the fix). Its owner reads the full line before signing`] : []),
      `shell for the entries without one: ${chosen.shell} (${shellWhy})`,
      `checked offline: ${machine} was not resolved or contacted, nothing was sent, no key was read`,
      `to send this set to ${machine}, remove --check (the owner still decides: ${ADMIN_VIEW.replace(/<machine>/g, machine)})`,
      '',
    ].join('\n'),
  );
  return EXIT.ok;
}

async function runSend(ctx: CommandContext, machine: string, flags: { ttl: number; why: string | undefined; waitSeconds: number | undefined }): Promise<number> {
  const { args, io } = ctx;
  const epochSeconds = (): number => Math.floor((io.now?.() ?? new Date()).getTime() / 1000);
  const json = args.json;
  // With --json every outcome is ONE document on stdout; the cause and the fix are always on stderr too.
  const failWith = (reason: string, message: string, code: number): number => {
    if (json) {
      io.stdout(`${JSON.stringify({ v: 1, ok: false, reason, message }, null, 2)}\n`);
    }
    return ctx.fail(message, code);
  };
  const withdrawing = args.withdraw !== undefined;
  // The manifest is read and validated BEFORE anything is resolved or connected: a bad manifest costs nothing.
  let manifestSource: { text: string } | undefined;
  if (!withdrawing) {
    const read = await readManifest(args.manifest as string, io);
    if (!read.ok) {
      if (read.kind === 'usage') {
        return printUsage(ctx, problem(read.message, read.fix.replaceAll('<machine>', machine), read.detail));
      }
      const errors = read.errors ?? [];
      if (json) {
        io.stdout(`${JSON.stringify({ v: 1, ok: false, valid: false, errors }, null, 2)}\n`);
      }
      io.stderr(`[fail] manifest not valid: ${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}\n${errors.map((e) => `  - ${formatManifestError(e)}\n`).join('')}`);
      return EXIT.failure;
    }
    manifestSource = { text: read.text };
  }
  const trusted = resolveTrustedPeer(ctx, machine, { reference: EXIT.reference, failure: EXIT.peer }, SELF_ADVICE.allow);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  const { self, peer } = trusted;
  const connection = connectionOf(ctx, peer);
  if (!connection.ok) {
    return connection.exit;
  }

  // The shell of an entry that names none: --shell, else the default of this peer (`machine peer connect <m> --shell`). Never guessed from the platform here.
  let manifest: Manifest | undefined;
  let shell: { value: Shell; source: 'flag' | 'peer-default' } | undefined;
  if (manifestSource !== undefined) {
    const chosen = resolveRunShell({ explicit: args.shell, peerDefault: connection.connection?.shell, platform: process.platform });
    const parsed = parseManifest(manifestSource.text, chosen.shell);
    if (!parsed.ok) {
      if (json) {
        io.stdout(`${JSON.stringify({ v: 1, ok: false, valid: false, errors: parsed.errors }, null, 2)}\n`);
      }
      io.stderr(`[fail] manifest not valid: ${parsed.errors.length} ${parsed.errors.length === 1 ? 'problem' : 'problems'}\n${parsed.errors.map((e) => `  - ${formatManifestError(e)}\n`).join('')}`);
      return EXIT.failure;
    }
    manifest = parsed.manifest;
    const msysRefusal = msysOfManifest(ctx, machine, manifest);
    if (msysRefusal !== undefined) {
      return msysRefusal;
    }
    if (chosen.source === 'platform') {
      if (manifest.entries.some((e) => e.shellFrom === 'default')) {
        return printUsage(ctx, problem(`some entries name no shell and ${machine} has no default shell on this machine.`, `machine batch-allow ${machine} --manifest ${args.manifest} --shell <cmd|ps|bash|sh>`, `or set it once with \`machine peer connect ${machine} --shell <shell>\` (nothing was sent: the shell is part of the entry the owner signs, it is never guessed)`));
      }
    } else {
      shell = { value: chosen.shell, source: chosen.source === 'explicit' ? 'flag' : 'peer-default' };
      if (chosen.source === 'peer-default' && manifest.entries.some((e) => e.shellFrom === 'default')) {
        ctx.out.detail(`shell ${chosen.shell}: the default of ${peer.name} (machine peer connect ${peer.name} --shell; --shell overrides it)`);
      }
    }
  }
  const wakeSettings = wakeSettingsFor(ctx, peer, connection.connection, (flag) => `machine batch-allow ${machine} ${withdrawing ? `--withdraw ${args.withdraw}` : `--manifest ${args.manifest}`} ${flag}`);
  if (!wakeSettings.ok) {
    if (json) {
      io.stdout(`${JSON.stringify({ v: 1, ok: false, reason: 'usage', message: `${wakeSettings.message} Fix: ${wakeSettings.fix}` }, null, 2)}\n`);
    }
    return ctx.out.fail(wakeSettings.message, wakeSettings.fix, EXIT.peer);
  }

  const sinks = stderrSinks(ctx);
  const connect = async (): Promise<{ ok: true; session: PeerSession } | { ok: false; message: string }> => {
    try {
      const target = await targetFor(ctx, peer, connection.connection, sinks.warn);
      const { connected } = await connectWithWake(makeWakeEnv(ctx, trusted, { requestedBy: 'run', sinks, pinned: pinnedOf(connection.connection) }), target, wakeSettings.settings);
      for (const failure of connected.failures) ctx.out.detail(`${failure}; connected through ${describeAddress(connected.address)}`);
      return { ok: true, session: connected.session };
    } catch (e) {
      return { ok: false, message: `cannot reach ${peer.name}: ${printable((e as Error).message, 400)}. Nothing was sent; the set is unchanged. Check \`machine ping ${peer.name}\`, or give --address <host:port>` };
    }
  };
  const call = async (input: { kind: 'request'; mode: 'submit' | 'status' } | { kind: 'withdraw'; setId: string }): Promise<AllowSetCall | { ok: false; reason: string; message: string }> => {
    // MACH-250: a SUBMIT is kept on this machine BEFORE the target is reached (a sleeping target must not hide what was asked of it from the Requests page). A question (--status)
    // and a withdraw are not kept. A store that cannot be written stops the send: nothing leaves this machine that the page could not show.
    let requestId: string | undefined;
    if (input.kind === 'request' && input.mode === 'submit') {
      requestId = randomUUID();
      try {
        const id = requestId;
        transactSentSets(ctx.configDir, (data) => ({ data: recordSentSet(data, { requestId: id, target: { uuid: peer.peerId, name: peer.name }, manifest: manifest as Manifest, ttl: flags.ttl, ...(flags.why !== undefined ? { why: flags.why } : {}), now: epochSeconds() }), changed: true, result: undefined }));
      } catch (e) {
        return { ok: false, reason: 'failed', message: `${(e as Error).message}` };
      }
    }
    const opened = await connect();
    if (!opened.ok) {
      const kept = requestId === undefined ? '' : ` The request is kept on this machine as pending delivery (the Requests page lists it as such): ${peer.name} does not hold it yet, run the same command again to deliver it.`;
      return { ok: false, reason: 'unreachable', message: requestId === undefined ? opened.message : opened.message.replace(' Nothing was sent; the set is unchanged.', kept) };
    }
    try {
      const common = { identity: self.identity, source: self.uuid, target: peer.peerId, peerName: peer.name, now: epochSeconds() };
      if (input.kind === 'withdraw') {
        return await allowSetOnPeer(opened.session, { ...common, kind: 'withdraw', setId: input.setId });
      }
      const answered = await allowSetOnPeer(opened.session, { ...common, kind: 'request', mode: input.mode, ttl: flags.ttl, manifest: manifest as Manifest, ...(requestId !== undefined ? { requestId } : {}), ...(flags.why !== undefined ? { why: flags.why } : {}) });
      if (requestId !== undefined) {
        const id = requestId;
        // The peer answered: delivered. A refusal means it holds nothing, so nothing stays pending; no answer or a broken connection leaves it pending (the set may or may not be stored).
        const kept = !answered.ok && (answered.reason === 'no-answer' || answered.reason === 'unexpected-answer');
        // No set id in the answer: the peer stored nothing (every command was already allowed), so nothing waits there.
        if (answered.ok && answered.ack.setId !== undefined) {
          const setId = answered.ack.setId;
          transactSentSets(ctx.configDir, (data) => ({ data: markSentSetDelivered(data, { requestId: id, setId, now: epochSeconds() }), changed: true, result: undefined }));
        } else if (answered.ok || !kept) {
          transactSentSets(ctx.configDir, (data) => ({ data: dropSentSet(data, id), changed: true, result: undefined }));
        }
      }
      return answered;
    } catch (e) {
      return { ok: false, reason: 'failed', message: `the request to ${peer.name} failed (${printable((e as Error).message, 300)}): the set may or may not be stored, ask again with --status` };
    } finally {
      opened.session.close();
    }
  };
  const failed = (r: { reason: string; message: string }): number => failWith(r.reason, `${peer.name}: ${r.message}`, r.reason === 'unreachable' || r.reason === 'no-answer' || r.reason === 'peer-too-old' || r.reason === 'unexpected-answer' || r.reason === 'failed' ? EXIT.peer : EXIT.failure);

  const first = withdrawing ? await call({ kind: 'withdraw', setId: args.withdraw as string }) : await call({ kind: 'request', mode: args.batchStatus === true ? 'status' : 'submit' });
  if (!first.ok) {
    return failed(first);
  }
  if (manifest !== undefined && first.ack.digest !== allowSetDigest(manifest)) {
    return failWith('unexpected-answer', `${peer.name} answered for another manifest than the one sent (its digest differs): it runs an incompatible version; run \`machine cli update\` on both machines`, EXIT.peer);
  }
  let ack = first.ack;
  let code: number = EXIT.ok;
  let outcome: string | undefined;
  if (flags.waitSeconds !== undefined && !withdrawing) {
    const nowMs = io.timing?.nowMs ?? ((): number => Date.now());
    const sleep = io.timing?.sleep ?? ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
    const started = nowMs();
    let lastProgress = started;
    let startSaid = false;
    for (;;) {
      const timeUp = nowMs() - started >= flags.waitSeconds * 1000;
      const end = waitEnd(ack, timeUp);
      if (end !== undefined) {
        code = end;
        outcome = end === EXIT.ok ? 'granted' : end === BATCH_EXIT.partial ? 'partial' : end === BATCH_EXIT.denied ? 'denied' : end === BATCH_EXIT.withdrawn ? 'withdrawn' : end === BATCH_EXIT.expired ? 'expired' : 'waiting';
        break;
      }
      // The wait is about to begin: said at once, before the first poll sleeps.
      if (!startSaid) {
        startSaid = true;
        ctx.out.progress(batchWaitStart(peer.name, flags.waitSeconds, ack.entries.length));
      }
      if (nowMs() - lastProgress >= BATCH_PROGRESS_MS) {
        lastProgress = nowMs();
        const done = ack.entries.filter((e) => isInForce(e.state)).length;
        ctx.out.progress(batchWaitProgress(peer.name, done, ack.entries.length, (flags.waitSeconds * 1000 - (nowMs() - started)) / 1000));
      }
      await sleep(BATCH_POLL_MS, io.timing?.signal);
      const next = await call({ kind: 'request', mode: 'status' });
      if (!next.ok) {
        return failed(next);
      }
      ack = next.ack;
    }
  }
  const rows = rowsOf(ack, manifest);
  const proposedAliases = proposedOf(rows, manifest);
  // --status of a manifest that is not stored: the target answered the expansion of its alias entries and created nothing.
  const preview = !withdrawing && args.batchStatus === true && ack.setId === undefined && ack.state !== 'granted';
  const step = preview ? `nothing is stored on ${peer.name}: send the manifest (the same command without --status) to ask its owner; the lines above are what each alias entry stands for there` : nextStep(peer.name, ack);
  const setLine = preview ? `preview only: no set is stored for this manifest on ${peer.name}, nothing was created` : ack.setId === undefined ? 'no set was stored: every command was already allowed' : `set ${ack.setId}   digest ${shortDigest(ack.digest)}   state ${ack.state}${ack.reason === undefined ? '' : ` (${printable(ack.reason, 200)})`}${ack.expiresAt !== undefined ? `   until ${stamp(ack.expiresAt)}` : ''}`;
  if (json) {
    io.stdout(
      `${JSON.stringify(
        {
          v: 1,
          ok: true,
          machine: peer.name,
          ...(shell === undefined ? {} : { shell }),
          set: { ...(ack.setId === undefined ? {} : { id: ack.setId }), digest: ack.digest, digestShort: shortDigest(ack.digest), state: ack.state, created: ack.created, ...(ack.expiresAt === undefined ? {} : { expiresAt: ack.expiresAt }), name: ack.name, ...(ack.reason === undefined ? {} : { reason: printable(ack.reason, 200) }) },
          ...(preview ? { preview: true } : {}),
          entries: rows,
          ...(proposedAliases.length === 0 ? {} : { proposedAliases }),
          nextStep: step,
          adminView: { available: true, cli: true, page: true, note: ADMIN_VIEW.replace(/<machine>/g, peer.name) },
          ...(outcome === undefined ? {} : { wait: { outcome, exitCode: code } }),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    io.stdout(formatHuman({ machine: peer.name, mode: withdrawing ? 'withdraw' : args.batchStatus === true ? 'status' : 'submit', ack, rows, proposedAliases, setLine, step, manifestLabel: args.manifest, preview }));
  }
  // The exit code stays the one of the outcome (waitEnd); a partial result is a warning, anything else a failure.
  if (outcome !== undefined && code !== EXIT.ok) {
    const end = batchWaitEnd(outcome, peer.name, ack);
    if (outcome === 'partial') {
      ctx.out.warn(end.cause, end.fix);
    } else {
      ctx.out.fail(end.cause, end.fix, code);
    }
  }
  return code;
}

/** The line printed when the wait starts: a wait never begins in silence. */
export function batchWaitStart(machine: string, waitSeconds: number, commands: number): string {
  return `waiting up to ${describeSeconds(waitSeconds)} for the owner of ${machine} to decide on ${commands} ${commands === 1 ? 'command' : 'commands'}`;
}

/** The line printed every 30 s while waiting. */
export function batchWaitProgress(machine: string, done: number, total: number, leftSeconds: number): string {
  return `still waiting for the owner of ${machine}: ${done} of ${total} allowed (${describeSeconds(Math.max(0, Math.round(leftSeconds)))} left)`;
}

/** How a wait ends without everything allowed: the cause and the one thing to do (the exit code is the exit code, not text). */
export function batchWaitEnd(outcome: string, machine: string, ack: AllowSetAck): { cause: string; fix: string } {
  const done = ack.entries.filter((e) => isInForce(e.state)).length;
  const status = `read the state again: machine batch-allow ${machine} --manifest <file|-> --status`;
  switch (outcome) {
    case 'partial':
      return ack.entries.some((e) => UNDECIDED.includes(e.state))
        ? { cause: `${done} of ${ack.entries.length} commands are allowed on ${machine}, the others still wait for its owner`, fix: status }
        : { cause: `the owner of ${machine} decided: ${done} of ${ack.entries.length} commands are allowed, the others were declined or can never be allowed`, fix: 'the states and notes are above; change what you ask for the others, then send the manifest again' };
    case 'denied':
      return { cause: `the owner of ${machine} denied the set${ack.reason === undefined ? ' without a reason' : `: ${printable(ack.reason, 200)}`}`, fix: 'change what you ask, then send the manifest again' };
    case 'withdrawn':
      return { cause: 'the set was withdrawn while waiting', fix: 'send the manifest again to ask again' };
    case 'expired':
      return { cause: `the set expired on ${machine} without a decision`, fix: 'send the manifest again, with a longer --ttl if the owner needs more time' };
    default:
      return { cause: `still waiting: no command is allowed on ${machine} yet and the --wait is over (the set stays there until it expires)`, fix: 'read it again: machine batch-allow ' + machine + ' --manifest <file|-> --status' };
  }
}

export function formatHuman(i: { machine: string; mode: 'submit' | 'status' | 'withdraw'; ack: AllowSetAck; rows: Row[]; proposedAliases: ProposedDefinition[]; setLine: string; step: string; manifestLabel: string | undefined; preview: boolean }): string {
  const { ack, machine } = i;
  const head =
    i.preview
      ? `[ok] preview from ${machine}: ${printable(ack.name, 60)}`
      : i.mode === 'withdraw'
      ? `[ok] set answered by ${machine}: ${printable(ack.name, 60)}`
      : i.mode === 'status'
        ? `[ok] state of the set on ${machine}: ${printable(ack.name, 60)}`
        : ack.setId === undefined
          ? `[ok] nothing to ask: ${printable(ack.name, 60)} is already allowed on ${machine}`
          : ack.created
            ? `[ok] set sent to ${machine}: ${printable(ack.name, 60)}`
            : `[ok] this set was already sent and still waits on ${machine} (same manifest: nothing new was stored, the notice recipients were not told again): ${printable(ack.name, 60)}`;
  const lines = [head, `  ${i.setLine}`];
  if (i.proposedAliases.length > 0) {
    lines.push(`  command aliases this manifest proposes (not defined on ${machine} yet: its owner reads each definition in full with the entries that use it; signing those entries also signs the definition):`);
    for (const d of i.proposedAliases) lines.push(`    <@${d.name}> = ${JSON.stringify(d.text)}  (used by ${d.usedBy.length === 1 ? 'entry' : 'entries'} ${d.usedBy.join(', ')})`);
  }
  for (const r of i.rows) {
    const what = r.text === undefined ? '' : `${r.id ?? ''} [${r.shell ?? '?'}] ${r.text}  `;
    lines.push(`  ${r.index}. ${what}${r.state}${r.note === undefined ? '' : ` (${r.note})`}`);
    if (r.expanded !== undefined) {
      lines.push(`       expands to: ${r.expanded}${r.proposed === undefined ? '' : `  (proposed: ${r.proposed.map((n) => `<@${n}>`).join(', ')} defined by this manifest)`}`);
    }
  }
  // Each on its own aligned line. "A set grants nothing and runs nothing" is said by --help, not by every output.
  const actions: Array<[label: string, value: string]> = [['Next', i.step]];
  if (ack.setId !== undefined && ack.state !== 'withdrawn' && ack.state !== 'expired' && ack.state !== 'granted' && ack.state !== 'denied') {
    actions.push(['Read again', `machine batch-allow ${machine} --manifest ${i.manifestLabel ?? '<file|->'} --status`], ['Withdraw', `machine batch-allow ${machine} --withdraw ${ack.setId}`]);
  }
  const width = Math.max(...actions.map(([label]) => label.length)) + 3;
  lines.push('', ...actions.map(([label, value]) => `  ${label.padEnd(width)}${value}`));
  return `${lines.join('\n')}\n`;
}
