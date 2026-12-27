import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { APP_MESSAGE_MAX_LIFETIME_SECONDS, APP_MESSAGE_MAX_PAYLOAD_BYTES, TOPIC_PATTERN, parseLifetime, retryDelaySeconds, type Json, type OutboxEntry, type SignedAppMessage, type SignedAppMessageAck } from '@wadeck-app/machine-core';
import { appInboxFile, readAppInbox, removeFromAppInbox } from './appMessageHandlers.js';
import { appMessageOutboxFile, type AckResult } from './appMessageOutbox.js';
import { QUEUED_REASONS, flushAppMessageOutbox, sendAppMessage, type AppMessageOutboxPort, type AppMessageSenderDeps, type AppMessageSendResult } from './appMessageSend.js';
import { readDaemonState } from './daemonPortFile.js';
import { reloadingOutbox } from './outboxShared.js';
import { markWake, pruneWake, readWake } from './outboxWake.js';
import { connectionOf, makeWakeEnv, pinnedOf, resolveTrustedPeer, stderrSinks, targetFor, wakeSettingsFor, type TrustedPeer } from './cliWake.js';
import { EXIT, type CommandContext } from './cliTypes.js';
import { withFileLock } from './fsutil.js';
import { readConnections } from './connectionsStore.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { connectToTarget, type PeerToReach } from './peerConnect.js';
import { SELF_ADVICE } from './selfAdvice.js';
import { readProcessStdin } from './stdinSource.js';
import { FileAuditLog } from './stores.js';
import { arityProblem, problem, usageFail } from './usageFail.js';
import { connectWithWake } from './wakeConnect.js';

// `machine send`, `machine outbox`, `machine inbox` (distributed-mode.md plan step 7, first version): the command line the task, queue and flow wrappers call.
// A DIRECT message to ONE machine: no quorum, no replication. The core is appMessageSend.ts (outbox first, send, removed only on the signed ack); this file is
// the command line around it: arguments, the payload, the real connection of the other peer commands (and, only with --wake, its Wake-on-LAN), the output.
// `--json` documents have stable fields: id, peer, topic, size, status, attempts, expiresAt (the wrappers parse them). status: acked (exit 0), queued (exit 0: the
// machine is off or did not answer, the daemon delivers it when it answers), waiting (exit 1: a failure that needs a fix, the message stays in the outbox).

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
const epochSecondsOf = (ctx: CommandContext): number => Math.floor((ctx.io.now?.() ?? new Date()).getTime() / 1000);
const KIB = `${APP_MESSAGE_MAX_PAYLOAD_BYTES / 1024} KiB`;

// ---- the row every command prints ----

interface MessageRow {
  id: string;
  peer: string;
  peerUuid: string;
  topic: string;
  size: number;
  status: 'acked' | 'queued' | 'waiting' | 'received';
  attempts: number;
  expiresAt: string | null;
}

/**
 * The outbox of one command: every call re-reads the file under its lock (the daemon flushes the same file, `outboxShared.ts`), and it remembers what it was
 * given: the size and the expiry of a message that is acknowledged (and so removed) before the command prints it.
 */
class RecordingOutbox implements AppMessageOutboxPort {
  readonly seen = new Map<string, { size: number; notAfter: number; attempts: number }>();

  constructor(private readonly inner: AppMessageOutboxPort) {}

  private remember(): void {
    for (const e of this.inner.list()) this.seen.set(e.id, { size: e.size, notAfter: e.notAfter, attempts: e.attempts });
  }

  enqueue(message: SignedAppMessage): { created: boolean } {
    const r = this.inner.enqueue(message);
    this.remember();
    return r;
  }

  due(): OutboxEntry[] {
    const due = this.inner.due();
    this.remember();
    return due;
  }

  list(): OutboxEntry[] {
    return this.inner.list();
  }

  ack(ack: SignedAppMessageAck, resolveKey: (uuid: string) => string | undefined): AckResult {
    return this.inner.ack(ack, resolveKey);
  }

  markSent(ids: readonly string[]): void {
    this.inner.markSent(ids);
  }

  sweep(): { expired: OutboxEntry[] } {
    return this.inner.sweep();
  }
}

interface Sender {
  configDir: string;
  deps: AppMessageSenderDeps;
  outbox: RecordingOutbox;
  nameOf: (uuid: string) => string;
}

/** The deps of the sender from the real files and the real connection of this machine. `wake`: only with --wake, the target is woken when it cannot be reached. */
function makeSender(ctx: CommandContext): Sender {
  const { configDir, io, args } = ctx;
  const now = (): number => epochSecondsOf(ctx);
  const self = readMachine(configDir);
  // The outbox is read first: a corrupt file stops here, naming the file (it is never replaced by an empty one).
  const auditFile = join(configDir, 'audit.log');
  const outbox = new RecordingOutbox(
    reloadingOutbox(appMessageOutboxFile(configDir), {
      now,
      audit: { write: (entry: Record<string, Json>) => withFileLock(auditFile, () => new FileAuditLog(auditFile).write({ ts: iso(now()), ...entry })) },
    }),
  );
  // A corrupt file stops here, naming it: the handle reads the file at every call, so it is read once now.
  outbox.list();
  const network = loadNetwork(configDir, now());
  const peerOf = (uuid: string): PeerToReach | undefined => network.directory.find(uuid);
  const deps: AppMessageSenderDeps = {
    self: { uuid: self.uuid, privateKeyPkcs8: self.identity.privateKeyPkcs8 },
    outbox,
    now,
    // --wake is stored with the message BEFORE the daemon can see it: only a marked message may wake its addressee when the daemon delivers it later.
    beforeEnqueue: (message) => {
      if (args.wake) {
        markWake(configDir, message.body.id);
      }
    },
    peer: (uuid) => {
      const p = peerOf(uuid);
      return p === undefined ? undefined : { name: p.name, identityPublicKey: p.identityPublicKey };
    },
    connect: async (uuid) => {
      const peer = peerOf(uuid) as PeerToReach;
      const connection = readConnections(configDir).peers[uuid];
      const sinks = stderrSinks(ctx);
      const target = await targetFor(ctx, peer, connection, sinks.warn);
      if (args.wake !== true) {
        // Never wakes: a sleeping machine is said, not woken (the type of the connection does not apply here either).
        return (await connectToTarget(self.identity, peer, target, undefined, undefined, io.wake?.simulateFailure)).session;
      }
      const settings = wakeSettingsFor(ctx, peer, connection);
      if (!settings.ok) {
        throw new Error(`${settings.message} Fix: ${settings.fix}`);
      }
      const env = makeWakeEnv(ctx, { self, peer } satisfies TrustedPeer, { requestedBy: 'deliver', sinks, pinned: pinnedOf(connection) });
      return (await connectWithWake(env, target, settings.settings)).connected.session;
    },
  };
  return { configDir, deps, outbox, nameOf: (uuid) => peerOf(uuid)?.name ?? uuid };
}

// ---- results ----

const FIXES: Record<string, (name: string, message: string) => string> = {
  unreachable: (name) => `machine wake ${name}, then machine outbox flush`,
  'no-answer': () => 'machine outbox flush',
  'in-doubt': () => 'machine outbox flush',
  'handler-failed': () => 'machine outbox flush',
  'not-allowed': (_name, message) => /Fix, on the admin machine: `([^`]+)`/.exec(message)?.[1] ?? 'machine admin message-rights --list',
  'no-handler': (name) => `run \`machine cli update\` on ${name}, then \`machine outbox flush\``,
  'peer-too-old': (name) => `run \`machine cli update\` on ${name}, then \`machine outbox flush\``,
  'invalid-answer': () => `run \`machine cli update\` on both machines, then \`machine outbox flush\``,
  'bad-ack': (name) => `run \`machine cli update\` on ${name}, then \`machine outbox flush\``,
  refused: () => 'machine list',
};

function rowOf(sender: Sender, result: AppMessageSendResult, entry: OutboxEntry | undefined): MessageRow & { wake?: boolean; delivery?: string; reason?: string; message?: string; fix?: string } {
  const seen = sender.outbox.seen.get(result.id);
  const base = {
    id: result.id,
    peer: sender.nameOf(result.to),
    peerUuid: result.to,
    topic: result.topic,
    size: entry?.size ?? seen?.size ?? 0,
    expiresAt: entry !== undefined ? iso(entry.notAfter) : seen !== undefined ? iso(seen.notAfter) : null,
    wake: readWake(sender.configDir).ids.has(result.id),
  };
  if (result.state === 'acked') {
    return { ...base, status: 'acked', delivery: result.status, attempts: (seen?.attempts ?? 0) + 1 };
  }
  const name = sender.nameOf(result.to);
  // The machine is off or silent: a later try fixes it, nothing for the person to do (queued). Anything else needs a fix (waiting, exit 1).
  return { ...base, status: QUEUED_REASONS.includes(result.reason) ? 'queued' : 'waiting', attempts: entry?.attempts ?? (seen?.attempts ?? 0) + 1, reason: result.reason, message: result.message, fix: (FIXES[result.reason] ?? (() => 'machine outbox flush'))(name, result.message) };
}

/** Prints the result of one message; returns its exit code (0 acknowledged or queued, 1 failed: it stays in the outbox until fixed). `warnDaemon`: say when nothing here will deliver a queued message. */
function printResult(ctx: CommandContext, row: ReturnType<typeof rowOf>, warnDaemon = false): number {
  if (row.status === 'acked') {
    ctx.out.result(row, `[ok] ${row.peer} acknowledged ${row.topic} message ${row.id} (${row.delivery ?? 'handled'})\n`);
    return EXIT.ok;
  }
  if (row.status === 'queued') {
    const why = row.reason === 'no-answer' ? `${row.peer} did not answer in time (it may have handled the message: sending it again is safe)` : `${row.peer} is not reachable now`;
    ctx.out.result(row, `[ok] queued: ${why}. The message ${row.id} is kept in ${appMessageOutboxFile(ctx.configDir)}; the daemon delivers it when ${row.peer} answers (\`machine outbox\` shows it)\n`);
    if (warnDaemon && !readDaemonState(ctx.configDir).running) {
      ctx.out.warn('queued, but the daemon is not running: it is delivered by `machine outbox flush` or when the daemon starts', 'machine daemon');
    }
    return EXIT.ok;
  }
  if (ctx.args.json) {
    ctx.io.stdout(`${JSON.stringify(row, null, 2)}\n`);
  }
  return ctx.out.fail(row.message ?? 'the message is waiting in the outbox', row.fix ?? 'machine outbox flush', EXIT.failure);
}

// ---- machine send ----

const SEND_FORM = '<machine> <topic> --stdin | --file <path> [--key <idempotency-key>] [--lifetime <duration>] [--wake] [--json]';

async function readPayload(ctx: CommandContext, ref: string, topic: string): Promise<{ ok: true; payload: Uint8Array } | { ok: false; exit: number }> {
  const { args, io } = ctx;
  const stop = (cause: string, fix: string, detail?: string): { ok: false; exit: number } => ({ ok: false, exit: usageFail(ctx, problem(cause, fix, detail)) });
  let payload: Buffer;
  if (args.file !== undefined) {
    try {
      const stat = statSync(args.file);
      if (!stat.isFile()) {
        return stop(`--file ${args.file}: it is not a file. Nothing was queued.`, `machine send ${ref} ${topic} --file <path>`);
      }
      if (stat.size > APP_MESSAGE_MAX_PAYLOAD_BYTES) {
        return stop(`--file ${args.file} is ${stat.size} bytes, above the ${KIB} limit of a message. Nothing was queued.`, `machine send ${ref} ${topic} --file <smaller file>`, 'send a reference (an id) and let the receiver read the data, or split it');
      }
      payload = readFileSync(args.file);
    } catch (e) {
      return stop(`--file ${args.file}: cannot read the file (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). Nothing was queued.`, `machine send ${ref} ${topic} --file <path>`, 'check the path, or pipe the payload with --stdin');
    }
  } else {
    // A terminal has no payload to give: say so instead of waiting for typed input. An injected reader (tests) is never a terminal unless said.
    const tty = io.stdinIsTty ?? (io.readStdin === undefined && process.stdin.isTTY === true);
    if (tty) {
      return stop('--stdin reads the standard input of this command, but it is a terminal. Nothing was queued.', `echo '{"id":"t1"}' | machine send ${ref} ${topic} --stdin`, 'pipe the payload, or give a file with --file <path>');
    }
    payload = await (io.readStdin ?? readProcessStdin)();
  }
  if (payload.length === 0) {
    return stop('the payload is empty. Nothing was queued.', `machine send ${ref} ${topic} --stdin`, 'an empty standard input or file is almost always a mistake in the pipe that feeds it');
  }
  if (payload.length > APP_MESSAGE_MAX_PAYLOAD_BYTES) {
    return stop(`the payload is more than ${KIB} (the limit of a message). Nothing was queued.`, `machine send ${ref} ${topic} --stdin`, 'send a reference (an id) and let the receiver read the data, or split it');
  }
  return { ok: true, payload };
}

export async function runSend(ctx: CommandContext): Promise<number> {
  const { args, rest } = ctx;
  const [ref, topic] = rest;
  if (ref === undefined) {
    return usageFail(ctx, problem('`machine send` needs a machine and a topic.', 'machine send <machine> <topic> --stdin', `usage: machine send ${SEND_FORM}`));
  }
  if (topic === undefined) {
    return usageFail(ctx, problem('`machine send` needs a topic after the machine.', `machine send ${ref} <topic> --stdin`, `usage: machine send ${SEND_FORM}`));
  }
  if (rest.length > 2) {
    return usageFail(ctx, arityProblem('send', `${ref} ${topic} --stdin`, undefined, rest[2], `usage: machine send ${SEND_FORM}`));
  }
  if (!TOPIC_PATTERN.test(topic)) {
    return usageFail(ctx, problem(`topic "${topic}" is not valid: lower case letters, digits, '.', '_' and '-', at most 64 characters, starting with a letter or a digit.`, `machine send ${ref} task --stdin`));
  }
  let lifetimeSeconds: number | undefined;
  if (args.lifetime !== undefined) {
    const fix = `machine send ${ref} ${topic} --stdin --lifetime 2h`;
    if (args.lifetime === 'permanent') {
      return usageFail(ctx, problem('--lifetime permanent does not exist: a message always expires (24h by default, 30d at most).', fix));
    }
    try {
      lifetimeSeconds = parseLifetime({ for: args.lifetime }, 0)?.expiresAt;
    } catch (e) {
      return usageFail(ctx, problem(`${(e as Error).message.replace(/^--for/, '--lifetime')}.`, fix, 'a duration is digits then s, m, h or d: 30m, 2h, 7d'));
    }
    if (lifetimeSeconds !== undefined && lifetimeSeconds > APP_MESSAGE_MAX_LIFETIME_SECONDS) {
      return usageFail(ctx, problem(`--lifetime ${args.lifetime} is above the limit of a message, 30 days.`, `machine send ${ref} ${topic} --stdin --lifetime 30d`));
    }
  }
  const given = (args.file !== undefined ? 1 : 0) + (args.sendStdin === true ? 1 : 0);
  if (given === 2) {
    return usageFail(ctx, problem('--file and --stdin cannot be combined: the payload comes from one place.', `machine send ${ref} ${topic} --file ${args.file as string}`));
  }
  if (given === 0) {
    return usageFail(ctx, problem('`machine send` needs the payload: --stdin or --file <path>.', `machine send ${ref} ${topic} --stdin`, `usage: machine send ${SEND_FORM}`));
  }
  const read = await readPayload(ctx, ref, topic);
  if (!read.ok) {
    return read.exit;
  }

  const trusted = resolveTrustedPeer(ctx, ref, { reference: EXIT.reference, failure: EXIT.failure }, SELF_ADVICE.peerOnly);
  if ('exit' in trusted) {
    return trusted.exit;
  }
  // --wake is checked BEFORE anything is queued: without a configured MAC it cannot work, and the person asked for it.
  if (args.wake) {
    const connection = connectionOf(ctx, trusted.peer);
    if (!connection.ok) {
      return connection.exit;
    }
    const settings = wakeSettingsFor(ctx, trusted.peer, connection.connection);
    if (!settings.ok) {
      return usageFail(ctx, problem(settings.message, settings.fix));
    }
  }
  const sender = makeSender(ctx);
  const result = await sendAppMessage(sender.deps, {
    to: trusted.peer.peerId,
    topic,
    payload: read.payload,
    ...(lifetimeSeconds !== undefined ? { lifetimeSeconds } : {}),
    ...(args.key !== undefined ? { idempotencyKey: args.key } : {}),
  });
  return printResult(ctx, rowOf(sender, result, sender.outbox.list().find((e) => e.id === result.id)), true);
}

// ---- machine outbox ----

const OUTBOX_FORM = '[flush] [--wake] [--json]';

function outboxRows(sender: Sender): Array<MessageRow & { wake: boolean; enqueuedAt: string; lastAttemptAt: string | null; nextAttemptAt: string | null }> {
  const wakeIds = readWake(sender.configDir);
  return sender.outbox.list().map((e) => ({
    id: e.id,
    peer: sender.nameOf(e.to),
    peerUuid: e.to,
    topic: e.topic,
    size: e.size,
    // Everything in the outbox is queued: delivered when the machine answers, or removed at its expiry.
    status: 'queued' as const,
    wake: wakeIds.ids.has(e.id),
    attempts: e.attempts,
    expiresAt: iso(e.notAfter),
    enqueuedAt: iso(e.enqueuedAt),
    lastAttemptAt: e.lastAttemptAt === null ? null : iso(e.lastAttemptAt),
    nextAttemptAt: e.lastAttemptAt === null ? iso(e.enqueuedAt) : iso(e.lastAttemptAt + retryDelaySeconds(e.attempts)),
  }));
}

export async function runOutbox(ctx: CommandContext): Promise<number> {
  const { args, rest } = ctx;
  const sub = rest[0];
  if (sub !== undefined && sub !== 'flush') {
    return usageFail(ctx, problem(`unknown outbox subcommand "${sub}".`, 'machine outbox flush', `usage: machine outbox ${OUTBOX_FORM}`));
  }
  if (rest.length > 1) {
    return usageFail(ctx, arityProblem('outbox', 'flush', undefined, rest[1]));
  }
  if (args.address !== undefined) {
    return usageFail(ctx, problem('--address only applies to `machine send`.', `machine send <machine> <topic> --stdin --address ${args.address}`, 'a flush uses the address of each addressee as the other commands find it: pinned, else the relay record'));
  }
  if (args.wake && sub !== 'flush') {
    return usageFail(ctx, problem('--wake only applies to `machine outbox flush`.', 'machine outbox flush --wake', 'listing the outbox sends nothing'));
  }
  const sender = makeSender(ctx);
  if (sub === undefined) {
    // What passed its expiry is dropped here, said plainly: a message sent every cycle (presence) is meant to expire when its target is off.
    const expired = sender.outbox.sweep().expired.map((e) => ({ id: e.id, peer: sender.nameOf(e.to), topic: e.topic, expiredAt: iso(e.notAfter) }));
    const live = sender.outbox.list();
    pruneWake(ctx.configDir, new Set(live.map((e) => e.id)));
    const rows = outboxRows(sender);
    const dropped = expired.map((e) => `expired before delivery: ${e.id} ${e.peer} ${e.topic} (not acknowledged by ${e.expiredAt}; nothing to fix)\n`).join('');
    const text = rows.length === 0 ? 'no message is waiting in the outbox\n' : `${rows.map((r) => `${r.id}  ${r.peer}  ${r.topic}  ${r.size} B  ${r.status}${r.wake ? ' wake' : ''}  attempts ${r.attempts}  next try ${r.nextAttemptAt ?? '-'}  expires ${r.expiresAt ?? '-'}`).join('\n')}\n`;
    ctx.out.result({ messages: rows, ...(expired.length === 0 ? {} : { expired }) }, dropped + text);
    return EXIT.ok;
  }
  const before = new Map(sender.outbox.list().map((e) => [e.id, e]));
  const results = await flushAppMessageOutbox(sender.deps);
  const rows = results.map((r) => rowOf(sender, r, sender.outbox.list().find((e) => e.id === r.id) ?? before.get(r.id)));
  const stillWaiting = sender.outbox.list().length;
  if (args.json) {
    ctx.out.result({ results: rows, waiting: stillWaiting }, '');
    for (const r of rows) if (r.status === 'waiting') {
      ctx.out.fail(r.message ?? 'waiting', r.fix ?? 'machine outbox flush', EXIT.failure);
    }
    return rows.some((r) => r.status === 'waiting') ? EXIT.failure : EXIT.ok;
  }
  if (results.length === 0) {
    ctx.out.say(`[ok] nothing is due: ${stillWaiting} message${stillWaiting === 1 ? '' : 's'} waiting (a message is sent again 60 s after the last try, then 2 min, 4 min, up to 1 h; \`machine outbox\` lists them)`);
    return EXIT.ok;
  }
  let exit: number = EXIT.ok;
  for (const r of rows) if (printResult(ctx, r) !== EXIT.ok) {
    exit = EXIT.failure;
  }
  return exit;
}

// ---- machine inbox ----

const INBOX_FORM = '[--topic <topic>] [--json] | ack <id>';

export function runInbox(ctx: CommandContext): number {
  const { args, rest, configDir } = ctx;
  const sub = rest[0];
  if (sub !== undefined && sub !== 'ack') {
    return usageFail(ctx, problem(`unknown inbox subcommand "${sub}".`, 'machine inbox ack <id>', `usage: machine inbox ${INBOX_FORM}`));
  }
  if (args.address !== undefined) {
    return usageFail(ctx, problem('--address only applies to `machine send`.', 'machine inbox', 'the inbox is a file of this machine, nothing is connected'));
  }
  if (sub === 'ack') {
    const id = rest[1];
    if (id === undefined) {
      return usageFail(ctx, problem('`machine inbox ack` needs the id of a message.', 'machine inbox ack <id>', 'the ids are listed by `machine inbox`'));
    }
    if (rest.length > 2) {
      return usageFail(ctx, arityProblem('inbox', 'ack <id>', undefined, rest[2]));
    }
    if (args.topic !== undefined) {
      return usageFail(ctx, problem('--topic only applies to `machine inbox` (the list).', `machine inbox --topic ${args.topic}`));
    }
    if (!removeFromAppInbox(configDir, id)) {
      return ctx.out.fail(`message ${id} is not in the inbox of this machine (already acknowledged, or never received).`, 'machine inbox', EXIT.failure);
    }
    ctx.out.result({ id, removed: true }, `[ok] removed message ${id} from the inbox\n`);
    return EXIT.ok;
  }
  if (rest.length > 1) {
    return usageFail(ctx, arityProblem('inbox', '', undefined, rest[1]));
  }
  const network = loadNetwork(configDir, epochSecondsOf(ctx));
  const messages = readAppInbox(configDir).messages.filter((m) => args.topic === undefined || m.topic === args.topic);
  const rows = messages.map((m) => ({
    id: m.id,
    peer: network.directory.find(m.origin)?.name ?? m.origin,
    peerUuid: m.origin,
    topic: m.topic,
    size: Buffer.from(m.payloadBase64, 'base64').length,
    status: 'received' as const,
    attempts: 0,
    expiresAt: m.notAfter === undefined ? null : iso(m.notAfter),
    issuedAt: iso(m.issuedAt),
    receivedAt: iso(m.receivedAt),
    payloadBase64: m.payloadBase64,
  }));
  const text = rows.length === 0 ? `no message in the inbox${args.topic === undefined ? '' : ` for the topic "${args.topic}"`} (${appInboxFile(configDir)})\n` : `${rows.map((r) => `${r.id}  from ${r.peer}  ${r.topic}  ${r.size} B  received ${r.receivedAt}`).join('\n')}\nmachine inbox --json has the payloads; machine inbox ack <id> removes one\n`;
  ctx.out.result({ messages: rows }, text);
  return EXIT.ok;
}
