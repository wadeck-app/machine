// The head of `machine status`: the state rows first (daemon, enrolled, allow list, version), then the problems with their fix. Healthy facts (config folder,
// revocation version, discovery, audit, run settings...) are not on the screen: they go to the log, `--verbose` shows them. Pure: no I/O.
import { problemLine } from './problemLine.js';
import { requestsWaitingText } from './pendingHint.js';
import type { BlobStatusAnswer } from './blobs/blobSubmit.js';
import type { ActorStatus } from './log/actorHost.js';
import type { LogStatus } from './log/logService.js';


export interface StatusHeadInput {
  name: string;
  uuid: string;
  version: string;
  configDir: string;
  daemon: { running: true; peerPort: number; pid: number } | { running: false };
  /** The lines after the first one of `daemonStateText` (the warning and the hint about the port file). */
  daemonExtra: string[];
  /** The version the running daemon executes, when it is the installed one (any other case is a warning on stderr). */
  daemonSameVersion?: string | undefined;
  enrolled: boolean;
  peers: number;
  policyVersion?: number | undefined;
  note?: string | undefined;
  policyMode: 'admin' | 'local';
  localPolicyKeyId?: string | undefined;
  revocationVersion?: number | undefined;
  problems: string[];
  /** The peers that announced another revocation list at their last handshake; `ago` is already worded ("1 min ago"). */
  peersBehind: Array<{ name: string; seen: number; ago: string }>;
  /** Requests held or refused and not allowed now (MACH-198): the row says how to list them. Absent or 0: no row. */
  requestsWaiting?: number | undefined;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function statusHead(o: StatusHeadInput): string[] {
  const rows: Array<[string, string]> = [
    ['Daemon', o.daemon.running ? `running (peer port ${o.daemon.peerPort}, pid ${o.daemon.pid})` : 'NOT running: `machine startup enable` (at login) or `machine daemon` (now)'],
    ['Enrolled', o.enrolled ? `yes, ${plural(o.peers, 'peer')}, ${o.policyVersion === undefined ? 'no policy (every command is refused)' : `policy version ${o.policyVersion}`}` : (o.note ?? 'not enrolled')],
    ['Allow list', o.policyMode === 'local' ? `local (policy key ${o.localPolicyKeyId ?? 'unknown: policy-mode.json is damaged'})` : 'admin'],
    ...((o.requestsWaiting ?? 0) > 0 ? [['Requests', requestsWaitingText(o.requestsWaiting as number)] as [string, string]] : []),
    ['Version', o.version],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  const problems = [
    ...o.daemonExtra.map((l) => `  ${l}`),
    ...o.problems.map((p) => `  ${problemLine(p)}`),
    ...o.peersBehind.map((p) => `  [warn] ${p.name} announced revocation version ${p.seen} at its last handshake, ${p.ago} (this machine holds ${o.revocationVersion}): \`machine ping ${p.name}\` checks now`),
  ];
  return [`${o.name} (${o.uuid})`, ...rows.map(([label, value]) => `  ${label.padEnd(width + 3)}${value}`), ...(problems.length === 0 ? [] : ['', ...problems])];
}

/** What the rows leave out: for the log. */
export function statusDetails(o: StatusHeadInput): string[] {
  return [
    `status: config ${o.configDir}`,
    ...(o.revocationVersion === undefined ? [] : [`status: revocations version ${o.revocationVersion}`]),
    ...(o.daemonSameVersion === undefined ? [] : [`status: the daemon runs the installed version ${o.daemonSameVersion}`]),
  ];
}

export interface StatusLogInput {
  configDir: string;
  queueFile: (actor: string) => string;
  /** Each is absent when the daemon did not answer (the caller warns). */
  blobs?: Extract<BlobStatusAnswer, { ok: true }> | undefined;
  log?: LogStatus | undefined;
  actors: ActorStatus[];
}

/** What the ordered log, the actor queues and the attachment store need the owner to see; a healthy store is one line for the log. */
export function statusLogLines({ configDir, queueFile, blobs, log, actors }: StatusLogInput): string[] {
  const warns: string[] = [];
  const store = `${configDir}/blobs`;
  if (log?.divergentSince !== undefined) {
    const d = log.divergentSince;
    warns.push(`[warn] DIVERGENT since entry ${d.index} of the log (${configDir}/log): ${d.cause}. ${d.fix}`);
    // shown while the divergence is not acknowledged: the list itself is history
    for (const l of log.lost ?? []) {
      warns.push(`[warn] message ${l.id} (entry ${l.index}) was removed here, its files (${store}) are lost: ${l.reason}. Send it again from its sender: machine distribute --actor <actor> --attach <file> -- <command>`);
    }
  }
  const blocked = new Set<string>();
  for (const a of actors) {
    if (a.error !== undefined) {
      warns.push(`[warn] actor "${a.actor}": the queue ${queueFile(a.actor)} cannot be read, nothing is delivered: ${a.error}. List: machine distribute status`);
    } else if (a.head !== undefined && (a.phase === 'blocked' || a.phase === 'unavailable')) {
      blocked.add(a.head.id);
      warns.push(`[warn] actor "${a.actor}" is ${a.phase} at ${a.head.id}: ${a.block?.reason ?? a.unavailableReason ?? 'no reason given'}. ${a.queued} message(s) kept in ${queueFile(a.actor)}. List: machine distribute status; drop this one (not delivered on this machine): machine distribute skip ${a.actor} ${a.head.id}`);
    }
  }
  for (const w of blobs?.waiting ?? []) {
    // a blocked head says it already
    if (!blocked.has(w.id)) {
      warns.push(`[warn] message ${w.id} of actor "${w.actor}" waits for ${w.missing.join(', ')}: it is kept in ${queueFile(w.actor)} and delivered once they are in ${store}. List: machine distribute status`);
    }
  }
  return [...warns, ...(blobs === undefined ? [] : [`attachments: ${blobs.files} files, ${blobs.bytes} of ${blobs.maxBytes} bytes in ${store}, kept ${blobs.keepDays} days`])];
}

/** The lines of the other modules: a warning stays on the screen (indented like the head), anything else is a fact for the log. */
export function partitionStatusLines(lines: readonly string[]): { shown: string[]; hidden: string[] } {
  const shown: string[] = [];
  const hidden: string[] = [];
  for (const line of lines) {
    if (/^\s*\[(warn|fail)\]/.test(line)) {
      shown.push(`  ${line.trimStart()}`);
    } else {
      hidden.push(`status: ${line}`);
    }
  }
  return { shown, hidden };
}
