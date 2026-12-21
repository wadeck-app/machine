import { nextBlock, type NextStep } from './nextBlock.js';

// The end screens of `machine join` and `machine setup`, as pure functions (no I/O): the exact text is tested in joinScreens.test.ts.

const row = (label: string, value: string): string => `  ${label.padEnd(12)} ${value}\n`;
const PLACEHOLDER_ROW = ' '.repeat(2 + 12 + 1);

/** `join` posted the candidacy and stopped: what to run, where. */
export function postedNext(): string {
  return nextBlock(['machine admin approve'], 'Next, on the admin machine:') + nextBlock(['machine join --resume'], 'Then here:');
}

export interface EnrolledView {
  name: string;
  uuid: string;
  adminKeyId: string;
  peers: ReadonlyArray<{ name: string; uuid: string }>;
  isAdminMachine: boolean;
  allowMode: 'admin' | 'local';
  /** The key of the local policy, when this machine just took the allow list over. */
  allowKeyId?: string;
  relayUrl: string;
  /** The address of the machine joined through (`join --via`). */
  via?: string;
  /** The mode chosen, when the relay did not carry it. */
  relayLacksPolicyMode?: string;
  adminKeyCopyText?: string;
  adminKeyCopyWarning?: string;
  /** Already formatted (it brings its own text), printed after the Next block. */
  startupHint?: string;
}

/** `join` enrolled this machine: aligned rows, then what to do next. */
export function enrolledScreen(v: EnrolledView): string {
  const peers =
    v.peers.length > 0
      ? v.peers.map((p, i) => (i === 0 ? row('Peers', `${p.name} (${p.uuid})`) : `${PLACEHOLDER_ROW}${p.name} (${p.uuid})\n`)).join('')
      : row('Peers', v.isAdminMachine ? 'none yet (first machine of the network)' : 'none');
  const allow =
    v.allowMode === 'local' ? `managed by this machine (policy mode local${v.allowKeyId !== undefined ? `, key ${v.allowKeyId}` : ''})` : 'managed by the network (policy mode admin)';
  const steps: NextStep[] = v.isAdminMachine
    ? [
        [`machine join ${v.relayUrl}`, 'on the other machine'],
        ['machine admin approve', 'here'],
        ...(v.allowMode === 'local' ? ['machine policy allow -- <command>' as NextStep] : []),
        'machine admin allow <machine> -- <command>',
      ]
    : v.allowMode === 'local'
      ? ['machine policy allow -- <command>', 'machine status']
      : [['machine admin allow <this machine> -- <command>', 'on the admin machine'], 'machine status'];
  return (
    `[ok] enrolled "${v.name}"\n\n` +
    row('Machine', v.uuid) +
    row('Admin key', v.adminKeyId) +
    peers +
    (v.via !== undefined ? row('Joined via', v.via) : '') +
    row('Allow list', allow) +
    (v.relayLacksPolicyMode !== undefined ? `  [warn] the relay did not carry it, so the admin sees "not declared" on the candidacy: tell them you chose ${v.relayLacksPolicyMode}\n` : '') +
    (v.adminKeyCopyText !== undefined && v.adminKeyCopyText !== '' ? `\n${v.adminKeyCopyText}\n` : '') +
    (v.adminKeyCopyWarning !== undefined ? `${v.adminKeyCopyText ? '' : '\n'}[warn] ${v.adminKeyCopyWarning}\n` : '') +
    nextBlock(steps) +
    (v.startupHint !== undefined && v.startupHint !== '' ? `\n${v.startupHint}` : '')
  );
}

/** `setup` with no relay: the machine is the first of a new network. */
export function setupDoneScreen(own: { name: string; uuid: string }): string {
  return (
    `[ok] this machine is the first of a new network, with NO relay (relay-free): "${own.name}" (${own.uuid})\n` +
    nextBlock([
      ['machine admin invite', 'here, to add a machine (the daemon must run)'],
      ['machine join --via <host:port>', 'on the new machine'],
      ['machine admin allow <machine> -- <command>', 'allow a command'],
    ])
  );
}
