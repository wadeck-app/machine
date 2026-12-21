import { nextLines } from './nextBlock.js';

// The head of `machine status`: the state rows first (daemon, enrolled, allow list), the details after, then the problems
// with their fix. The other lines of the screen (admin key copy, audit, discovery...) follow the head, each built by its own module.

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
}

export function statusHead(o: StatusHeadInput): string[] {
  const rows: Array<[string, string]> = [
    ['Daemon', o.daemon.running ? `running (peer port ${o.daemon.peerPort}, pid ${o.daemon.pid}${o.daemonSameVersion === undefined ? '' : `, version ${o.daemonSameVersion}, same as installed`})` : 'NOT running'],
    ['Enrolled', o.enrolled ? `yes, ${o.peers} peer(s), ${o.policyVersion === undefined ? 'no policy (every command is refused)' : `policy version ${o.policyVersion}`}` : (o.note ?? 'not enrolled')],
    ['Allow list', o.policyMode === 'local' ? `local (this machine manages its own list, policy key ${o.localPolicyKeyId ?? 'unknown: policy-mode.json is damaged'})` : 'admin (signed by the admin)'],
    ...(o.revocationVersion === undefined ? [] : [['Revocations', `version ${o.revocationVersion}`] as [string, string]]),
    ['Version', o.version],
    ['Config', o.configDir],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  const problems = [
    ...o.daemonExtra.map((l) => `  ${l}`),
    ...o.problems.map((p) => `  [warn] ${p}`),
    ...o.peersBehind.flatMap((p) => [`  [warn] ${p.name} announced revocation version ${p.seen} at its last handshake, ${p.ago} (this machine holds ${o.revocationVersion})`, ...nextLines([`machine ping ${p.name}`], 'To check now:')]),
  ];
  const start = o.daemon.running ? [] : nextLines([['machine startup enable', 'at login'], ['machine daemon', 'now']], 'Start the daemon:');
  return [
    `${o.name} (${o.uuid})`,
    '',
    ...rows.map(([label, value]) => `  ${label.padEnd(width + 3)}${value}`),
    ...(problems.length === 0 ? [] : ['', ...problems]),
    ...(start.length === 0 ? [] : ['', ...start]),
  ];
}
