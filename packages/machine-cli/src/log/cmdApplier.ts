import { actorNameProblem, authorizeInShells, getErrorMessage, isRecord, parseAttachments, type ActorMessage, type Attachment, type PolicyBody, type PolicyMode, type Shell } from '@wadeck-app/machine-core';
import type { BlobStore } from '../blobs/blobStore.js';
import type { Json } from '@wadeck-app/machine-core';
import { runCommand, type RunOptions, type RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { inputRefusal, type AuditSink, type UsageStore } from '../peerService.js';
import { noPolicyMessage } from '../noPolicy.js';
import { ApplyFailure, CMD_TOPIC, type AppliedCommand, type ApplyDetail, type ApplyHint, type LogApplier, type LogService } from './logService.js';
import { readLogSettings } from './logSettings.js';

// APPLIER OF THE REPLICATED ALIAS COMMAND (D-LOG-12, tool-applier-contract.md section 1): the topic `cmd` carries `{ text, stdin? }`, the text of an alias command
// such as `<@queue> push build.done`. Every node does the SAME steps with ITS OWN files, through the code of `machine run` on the target side (`authorize` of
// machine-core: alias expansion with the signed table of this node, deny list, the allow list that applies to the caller, limits; `inputRefusal` for the body;
// `runCommand` to launch): nothing here is a second implementation of a rule. The caller is the PROPOSER of the slot (authenticated by the ballot), never `origin`.
// The command text never travels as a shell string built here: the line that runs is the expansion of an entry the admin signed, launched with the shell of that entry.

/** The exit code of a tool that refuses a command by its OWN deterministic rule (same answer on every node): recorded as refused, not as a failure. */
export const EXIT_REFUSED = 10;
/** The exit code of a tool that is too old for the command (BSD EX_TEMPFAIL, chosen by the contract): recorded as unsupported, with the fix to update the tool here. */
export const EXIT_UNSUPPORTED = 75;
const STDERR_CHARS = 200;

// Child text is shown in a result: first non-empty line, no control character, bounded. It is never executed.
const oneLine = (text: string, max: number): string => {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = first.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
};

export interface CmdApplierDeps {
  /** For the limits of log-settings.json (cmdTimeoutMs, cmdMaxInputBytes, cmdMaxOutputBytes), read at each command. */
  configDir: string;
  self: { uuid: string; name: string };
  policy: () => PolicyBody | undefined;
  policyMode: () => PolicyMode;
  usage: UsageStore;
  audit: AuditSink;
  /** Epoch seconds. */
  now: () => number;
  nameOf: (uuid: string) => string;
  /** Registered on this machine (itself included). The allow list of an unknown uuid would be the default list: it is refused instead. */
  isKnownMachine: (uuid: string) => boolean;
  /** `cmdIdempotent` of log-settings.json, read when the daemon asks. */
  idempotent: () => boolean;
  /** The queues of the actors (actorHost.ts): a message is stored there, never run here. */
  actors: { enqueue: (actor: string, message: ActorMessage) => void };
  /** The attachment store: which message needs which file (attachments.md section 5). The files are not waited for. */
  blobs: Pick<BlobStore, 'addRef'>;
  platform?: 'windows' | 'posix';
  /** The shells tried, in order, for the allow check (an alias command carries no shell: the first shell with an allowing entry is used). Default: this platform's. */
  shells?: Shell[];
  /** Tests: the launcher (default: the `runCommand` of `machine run`). */
  run?: (options: RunOptions) => Promise<RunResult>;
}

/** A failure of this applier: the cause, the fix and the detail (`code` at least) kept in the outcome. */
const refuse = (why: string, fix: string, detail: ApplyDetail): ApplyFailure => new ApplyFailure(`${why}. Fix: ${fix}`, detail);

/** The body of a `cmd` command, or the problem. */
function readBody(args: unknown): { text: string; stdin?: string; actor?: string; attachments?: Attachment[] } | string {
  if (!isRecord(args)) {
    return 'it is not an object';
  }
  const o = args;
  for (const k of Object.keys(o)) if (k !== 'text' && k !== 'stdin' && k !== 'actor' && k !== 'attachments') {
    return `unknown field "${k}"`;
  }
  if (typeof o['text'] !== 'string' || o['text'].length === 0) {
    return '"text" must be a non-empty string';
  }
  if (o['stdin'] !== undefined && typeof o['stdin'] !== 'string') {
    return '"stdin" must be a string when present';
  }
  if (o['actor'] !== undefined && actorNameProblem(o['actor']) !== undefined) {
    return `"actor": ${actorNameProblem(o['actor'])}`;
  }
  const parsed = o['attachments'] === undefined ? undefined : parseAttachments(o['attachments']);
  if (parsed !== undefined && !parsed.ok) {
    return parsed.reason;
  }
  const attachments = parsed?.attachments ?? [];
  if (attachments.length > 0 && o['actor'] === undefined) {
    return 'attachments need an "actor": submit with --actor <name>';
  }
  return { text: o['text'], ...(o['stdin'] === undefined ? {} : { stdin: o['stdin'] as string }), ...(o['actor'] === undefined ? {} : { actor: o['actor'] as string }), ...(attachments.length === 0 ? {} : { attachments }) };
}

export function cmdApplier(deps: CmdApplierDeps): LogApplier {
  const platform = deps.platform ?? (process.platform === 'win32' ? 'windows' : 'posix');
  const shells: Shell[] = deps.shells ?? (platform === 'windows' ? ['cmd', 'ps'] : ['sh', 'bash', 'ps']);
  const run = deps.run ?? runCommand;
  // A command that ends before its `accepted` line would have no row in `machine log`: it is audited as refused. No `shell`: a line with one opens a
  // request waiting for an Allow (requests.ts), which a replicated command cannot use (the log does not replay it).
  const audited = (cmd: AppliedCommand, reason: string, command: string | undefined, failure: ApplyFailure): ApplyFailure => {
    try {
      deps.audit.write({ ts: new Date(deps.now() * 1000).toISOString(), event: 'refused', source: cmd.proposer, id: cmd.proposalId, reason, ...(command === undefined ? {} : { command }), via: 'ordered-log', index: cmd.index });
      return failure;
    } catch (e) {
      return new ApplyFailure(`${failure.message} (and the audit log could not be written (${getErrorMessage(e)}): \`machine log\` does not show this command. Fix: fix the disk or the permissions of the audit log of this machine)`, failure.detail);
    }
  };
  return {
    // Declared by the owner of this machine in log-settings.json (cmdIdempotent): a stand-in for a per-entry declaration of the plugin.
    get idempotent(): boolean {
      return deps.idempotent();
    },
    // the queue drops a slot it already holds
    idempotentFor: (args: unknown): boolean => isRecord(args) && args['actor'] !== undefined,
    async apply(cmd: AppliedCommand): Promise<void | ApplyHint> {
      if (cmd.topic !== CMD_TOPIC) {
        return;
      }
      const body = readBody(cmd.args);
      if (typeof body === 'string') {
        throw audited(cmd, 'invalid-command', undefined, refuse(`the command at index ${cmd.index} is not { "text": "<alias command>", "stdin"?: "<text>" } (${body})`, 'submit it with machine distribute -- <command>; a command written by another program must use this shape', { code: 'applier-threw' }));
      }
      const proposerName = deps.nameOf(cmd.proposer);
      if (!deps.isKnownMachine(cmd.proposer)) {
        throw audited(cmd, 'unknown-proposer', body.text, refuse(`the proposer ${cmd.proposer} is not a machine registered here (its allow list is unknown), so the command at index ${cmd.index} was not run`, 'register that machine on this one (machine peer import, or the admin approval), then submit the command again: the log does not replay it', { code: 'not-allowed-here' }));
      }
      if (body.actor !== undefined) {
        const max = readLogSettings(deps.configDir).cmdMaxInputBytes;
        if (body.stdin !== undefined && Buffer.byteLength(body.stdin) > max) {
          throw audited(cmd, 'input-too-large', body.text, refuse(`the body is above cmdMaxInputBytes ${max} of log-settings.json: the message was not queued`, 'raise cmdMaxInputBytes in log-settings.json on this machine, or send a smaller body', { code: 'not-allowed-here' }));
        }
        // Persisted before the cursor moves; the allow check is made at delivery (a message waits for the signature it lacks). A throw records the failure.
        // The refs first: a message is never queued without them. Replaying them is harmless (one ref per index).
        for (const a of body.attachments ?? []) {
          try {
            deps.blobs.addRef(a.sha256, a.size, { index: cmd.index, at: cmd.at });
          } catch (e) {
            throw audited(cmd, 'not-queued', body.text, refuse(`the command at index ${cmd.index} was not queued: ${getErrorMessage(e)}`, 'fix the cause named there, then send the message again with its files', { code: 'applier-threw' }));
          }
        }
        deps.actors.enqueue(body.actor, { id: cmd.proposalId, index: cmd.index, command: body.text, ...(body.stdin === undefined ? {} : { stdin: body.stdin }), at: cmd.at, author: cmd.proposer, catchup: cmd.catchup, ...(body.attachments === undefined ? {} : { attachments: body.attachments }) });
        return { kind: 'deferred', reason: `queued for actor "${body.actor}". Read it with: machine distribute status` };
      }
      const policy = deps.policy();
      const mode = deps.policyMode();
      if (policy === undefined) {
        throw audited(cmd, 'no-policy', body.text, new ApplyFailure(`not run here: ${noPolicyMessage(mode === 'local' ? 'local' : 'admin', deps.self.name)}`, { code: 'not-allowed-here' }));
      }

      // The same decision function as a request of a peer: expansion with the signed table of THIS node, deny list, the list of the PROPOSER, limits. The first shell that allows it.
      const judged = authorizeInShells(policy, cmd.proposer, body.text, shells, deps.now(), (key) => deps.usage.count(key), mode, deps.self.name, platform);
      if (!judged.allowed) {
        const r = judged.refusal;
        const fixAllow = mode === 'local' ? `machine policy allow --peer ${proposerName} --shell ${shells[0] as string} -- ${body.text}` : `on the admin machine: machine admin allow ${deps.self.name} --shell ${shells[0] as string} -- ${body.text} (the proposer ${proposerName} must be covered by the list that applies to it on this machine; the same entry is needed on every machine that applies this command)`;
        if (r.reason === 'unknown-alias' || r.reason === 'invalid-alias') {
          throw audited(cmd, r.reason, body.text, new ApplyFailure(`not run here: ${r.message.replace(/\. Nothing was held$/, '')}`, { code: 'alias-unknown' }));
        }
        if (r.reason === 'invalid-request') {
          throw audited(cmd, r.reason, body.text, refuse(`not run here: ${r.message}`, 'submit a command of 1 to 2048 printable ASCII characters', { code: 'not-allowed-here' }));
        }
        throw audited(cmd, r.reason, body.text, refuse(`not allowed here: "${body.text}" is not allowed for the proposer ${proposerName} on ${deps.self.name} (${r.message})`, fixAllow, { code: 'not-allowed-here' }));
      }
      const { decision, shell } = judged;

      // The body: only an entry that declares an input gets a pipe; the rule of the entry decides what it may hold (the same check as a payload of `machine run`)
      let stdin: Uint8Array | undefined;
      if (body.stdin !== undefined) {
        const settings = readLogSettings(deps.configDir);
        stdin = Buffer.from(body.stdin, 'utf8');
        if (stdin.length > settings.cmdMaxInputBytes) {
          throw audited(cmd, 'input-too-large', body.text, refuse(`the body is ${stdin.length} bytes, above cmdMaxInputBytes ${settings.cmdMaxInputBytes} of log-settings.json: the command was not run`, `raise cmdMaxInputBytes in log-settings.json on this machine, or submit a smaller body (a reference instead of the data)`, { code: 'not-allowed-here' }));
        }
        const refused = inputRefusal(decision.entry, stdin, undefined);
        if (refused !== undefined) {
          throw audited(cmd, refused.reason, body.text, refuse(`not run here: ${refused.message}`, `on the admin machine: machine admin allow ${deps.self.name} --stdin text|json --stdin-chars <families> -- ${body.text}`, { code: 'not-allowed-here' }));
        }
      } else {
        // No body: still refused when the field list of the entry requires a field.
        const refused = inputRefusal(decision.entry, undefined);
        if (refused !== undefined) {
          throw audited(cmd, refused.reason, body.text, refuse(`not run here: ${refused.message}`, 'submit the command again with a JSON body that holds the required fields', { code: 'not-allowed-here' }));
        }
      }
      const settings = readLogSettings(deps.configDir);

      // Audit BEFORE the launch (as `machine run` does): the acceptance is recorded, the source is the PROPOSER. A call is counted when accepted.
      const ts = new Date(deps.now() * 1000).toISOString();
      const record: Record<string, Json> = { ts, event: 'accepted', source: cmd.proposer, id: cmd.proposalId, shell, command: body.text, via: 'ordered-log', index: cmd.index };
      if (decision.template !== undefined) {
        record['template'] = decision.template;
      }
      if (decision.aliases !== undefined) {
        record['expanded'] = decision.command;
        record['aliases'] = decision.aliases;
      }
      try {
        deps.audit.write(record);
      } catch (e) {
        throw refuse(`cannot write the audit log (${(e as Error).message}): the command at index ${cmd.index} was not run`, 'fix the disk or the permissions of the audit log of this machine', { code: 'applier-threw' });
      }
      deps.usage.record(decision.entryKey);

      const name = `"${decision.command}"`;
      let r: RunResult;
      try {
        r = await run({
          shell,
          command: decision.command,
          ...(decision.entry.input !== undefined ? { stdin: stdin ?? new Uint8Array(0) } : {}),
          timeoutMs: settings.cmdTimeoutMs,
          suspend: { tickMs: settings.cmdSuspendTickMs, gapMs: settings.cmdSuspendGapMs },
          maxOutputBytes: settings.cmdMaxOutputBytes,
          // the context of the command, set by the daemon: never part of the replicated text
          extraEnv: {
            MACHINE_LOG_INDEX: String(cmd.index),
            // MACHINE_LOG_ID is the signal "this process is the application of a log entry"; the long name stays until the installed wrappers stop reading it
            MACHINE_LOG_ID: cmd.proposalId,
            MACHINE_LOG_PROPOSAL_ID: cmd.proposalId,
            MACHINE_LOG_AT: String(cmd.at),
            MACHINE_LOG_ORIGIN: cmd.origin,
            MACHINE_LOG_PROPOSER: cmd.proposer,
            MACHINE_LOG_SELF: cmd.self,
            MACHINE_LOG_CATCHUP: cmd.catchup ? '1' : '0',
          },
        });
      } catch (e) {
        try {
          deps.audit.write({ ts: new Date(deps.now() * 1000).toISOString(), event: 'failed', id: cmd.proposalId, error: (e as Error).message });
        } catch {
          // the run already failed: the cause below is what the owner must read
        }
        throw refuse(`${name} could not be started: ${oneLine((e as Error).message, 300)}`, 'check the shell and the program of the alias on this machine (machine admin cmd-alias set ...), then submit the command again', { code: 'start-failed' });
      }
      const ran: ApplyDetail = { durationMs: r.durationMs, ...(r.startedAtMs === undefined ? {} : { startedAt: new Date(r.startedAtMs).toISOString() }) };
      try {
        // `via` then `index`, as on the accepted line: idle-suspend does not count the lines of a replicated write
        deps.audit.write({ ts: new Date(deps.now() * 1000).toISOString(), event: 'completed', id: cmd.proposalId, exitCode: r.exitCode, timedOut: r.timedOut, truncated: r.truncated, durationMs: r.durationMs, ...(r.startedAtMs === undefined ? {} : { startedAt: new Date(r.startedAtMs).toISOString() }), via: 'ordered-log', index: cmd.index });
      } catch (e) {
        // the command ran: a bookkeeping failure is reported, never turned into "could not run"
        throw refuse(`${name} ran but its completion could not be written to the audit log (${(e as Error).message})`, 'fix the disk or the permissions of the audit log of this machine', { code: 'applier-threw', ...(r.exitCode === null ? {} : { exit: r.exitCode }), ...ran });
      }
      // a suspend of the machine is not counted (the timeout is active time): said when it happened, never silent
      const suspend = r.suspendedMs === undefined ? '' : `a suspend of ${r.suspendedMs} ms was not counted`;
      if (r.timedOut) {
        throw refuse(`${name} was killed after ${settings.cmdTimeoutMs} ms${suspend === '' ? ' (timeout)' : ` of active time (${suspend})`}`, 'make the tool answer faster, or raise "cmdTimeoutMs" in log-settings.json on this machine', { code: 'timeout', ...ran });
      }
      if (r.truncated) {
        throw refuse(`${name} wrote more than ${settings.cmdMaxOutputBytes} bytes and was stopped`, 'the tool must keep its output short (logs go to a file), or raise "cmdMaxOutputBytes" in log-settings.json on this machine', { code: 'output-too-large', ...ran });
      }
      const first = oneLine(r.stderr, STDERR_CHARS);
      if (r.exitCode === 0) {
        // a slow success is told before a slower one is killed (then this machine would become divergent); the alias form is named, never the expansion
        const slow = r.durationMs * 100 > settings.cmdTimeoutMs * settings.cmdSlowPercent
          ? `slow: "${body.text}" took ${r.durationMs} ms (more than ${settings.cmdSlowPercent} % of cmdTimeoutMs ${settings.cmdTimeoutMs}): the tool must answer faster, a command longer than the timeout is killed and this machine becomes divergent`
          : '';
        const note = [slow, suspend, first === '' ? '' : `stderr: ${first}`].filter((p) => p !== '');
        // the stderr line alone stays as before (no prefix) when nothing else is told
        return { kind: 'done', ...(note.length === 0 ? {} : { note: note.length === 1 && first !== '' ? first : note.join('; ') }), code: 'ok', exit: 0, ...ran };
      }
      if (r.exitCode === EXIT_REFUSED) {
        return { kind: 'refused', reason: first === '' ? `${name} refused the command (exit ${EXIT_REFUSED}, nothing on stderr)` : first, code: 'refused', exit: EXIT_REFUSED, ...ran };
      }
      if (r.exitCode === EXIT_UNSUPPORTED) {
        return { kind: 'unsupported', reason: `${name} needs a newer version of the tool on this machine (exit ${EXIT_UNSUPPORTED})${first === '' ? '' : `: ${first}`}`, fix: 'update the tool on this machine; the command is not replayed, repair the state of the tool by hand if needed', code: 'unsupported', exit: EXIT_UNSUPPORTED, ...ran };
      }
      throw refuse(`${name} failed with exit code ${String(r.exitCode)}${first === '' ? ' (nothing on stderr)' : `: ${first}`}`, 'read the log of the tool on this machine; the command stays recorded as failed here and the log goes on', { code: 'exit-nonzero', ...(r.exitCode === null ? {} : { exit: r.exitCode }), ...ran });
    },
  };
}

/** Registers the applier of the internal topic `cmd` (before the log starts applying). */
export function registerCmdApplier(service: Pick<LogService, 'registerApplier'>, deps: CmdApplierDeps): void {
  service.registerApplier(CMD_TOPIC, cmdApplier(deps));
}
