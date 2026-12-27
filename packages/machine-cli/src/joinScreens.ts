import { nextBlock, type NextStep } from './nextBlock.js';

// The screens of `machine join` and `machine setup`, as pure functions (no I/O): the exact text and its line budget are tested in joinScreens.test.ts.
// The facts the screens leave out (uuids, key ids, the address joined through) are returned by `enrolledDetails` for the log (`--verbose` shows them).

const STARTUP_STEP: NextStep = ['machine startup enable', 'at login (optional)'];

/** `join` posted the candidacy and stopped (--no-wait): what to run, where. */
export function postedNext(): string {
  return nextBlock([['machine admin approve', 'on the admin machine'], ['machine join --resume', 'here, once it is approved']]);
}

/** `join` on a machine that is already in a network: the cause and the fix, in the words of the screen (two short lines). */
export function alreadyJoinedFailure(o: { relayUrl?: string; waiting: boolean }): { cause: string; fix: string } {
  if (o.relayUrl === undefined) {
    return { cause: 'this machine is already enrolled in a network', fix: '`machine status` shows its state; `machine join --force` joins again' };
  }
  if (o.waiting) {
    return {
      cause: `this machine already joined ${o.relayUrl} and its enrollment is waiting for the admin`,
      fix: '`machine join --resume` keeps waiting (the admin runs `machine admin approve`); `machine join --force` starts over and replaces the saved relay token',
    };
  }
  return { cause: `this machine already joined the network of ${o.relayUrl}`, fix: '`machine status` shows its state; `machine join --force` joins again and replaces the saved relay token' };
}

/** The relay login of `join`: the code and the page on their own lines, then one instruction. `titled`: no step header names the screen. */
export function deviceLoginLines(o: { userCode: string; verificationUrl: string; minutes: number; titled: boolean }): string {
  return `${o.titled ? 'Relay login:\n' : ''}  Code   ${o.userCode}\n  Page   ${o.verificationUrl}\nApprove it in the relay console (compare the code and the source address). Waiting up to ${o.minutes} min, Ctrl-C stops.\n`;
}

/** What `join` says once the token is saved and the candidacy is posted. The machine that approves itself says nothing: its enrollment line follows at once. */
export function joinedLine(o: { relayUrl: string; name: string; label: string; resumed: boolean; selfApproves: boolean; expiry: string }): string {
  if (o.selfApproves) {
    return '';
  }
  return `[ok] ${o.resumed ? 'resuming on' : 'joined'} ${o.relayUrl} as "${o.name}"; candidacy posted, it ${o.expiry}\n`;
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
  /** `--auto-startup` enabled it already: no step to suggest. */
  startupEnabled?: boolean;
}

const MAX_PEERS_SHOWN = 4;

function peersText(v: EnrolledView): string {
  if (v.peers.length === 0) {
    return v.isAdminMachine ? 'first machine of the network' : 'no peers yet';
  }
  const names = v.peers.slice(0, MAX_PEERS_SHOWN).map((p) => p.name);
  const more = v.peers.length - names.length;
  return `peers ${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** `join` enrolled this machine: one line of facts, the warnings, then what to do next. */
export function enrolledScreen(v: EnrolledView): string {
  const allow = v.allowMode === 'local' ? `managed by this machine${v.allowKeyId !== undefined ? ` (key ${v.allowKeyId})` : ''}` : 'managed by the network';
  const startup: NextStep[] = v.startupEnabled === true ? [] : [STARTUP_STEP];
  const steps: NextStep[] = v.isAdminMachine
    ? [
        [`machine join ${v.relayUrl}`, 'on the other machine'],
        ['machine admin approve', 'here'],
        ...(v.allowMode === 'local' ? ['machine policy allow -- <command>' as NextStep] : []),
        'machine admin allow <machine> -- <command>',
        ...startup,
      ]
    : v.allowMode === 'local'
      ? ['machine policy allow -- <command>', 'machine status', ...startup]
      : [['machine admin allow <this machine> -- <command>', 'on the admin machine'], 'machine status', ...startup];
  return (
    `[ok] enrolled "${v.name}": ${peersText(v)}; allow list ${allow}\n` +
    (v.relayLacksPolicyMode !== undefined ? `[warn] the relay did not carry the allow list choice, so the admin sees "not declared": tell them you chose ${v.relayLacksPolicyMode}\n` : '') +
    (v.adminKeyCopyText !== undefined && v.adminKeyCopyText !== '' ? `${v.adminKeyCopyText}\n` : '') +
    (v.adminKeyCopyWarning !== undefined ? `[warn] ${v.adminKeyCopyWarning}\n` : '') +
    nextBlock(steps)
  );
}

/** The line of the encrypted admin key copy the approval carried: the screen keeps one short sentence (the JSON `text` and the path stay as they are). */
export function shortCopyText(copy: { state: string; text: string }): string {
  return copy.state === 'stored' ? '[ok] encrypted admin key copy stored (the admin passphrase never travelled; it opens it)' : copy.text;
}

/** The facts of the enrollment that the screen does not carry, one per line, for the log. */
export function enrolledDetails(v: EnrolledView): string[] {
  return [`enrolled: machine ${v.uuid}, admin key ${v.adminKeyId}`, ...v.peers.map((p) => `enrolled: peer ${p.name} (${p.uuid})`), ...(v.via !== undefined ? [`enrolled: joined via ${v.via}`] : [])];
}

/** `setup` with no relay: the machine is the first of a new network. */
export function setupDoneScreen(own: { name: string; uuid: string }, startupEnabled = false): string {
  return (
    `[ok] "${own.name}" is the first machine of a new network (no relay)\n` +
    nextBlock([
      ['machine admin invite', 'here, to add a machine (the daemon must run)'],
      ['machine join --via <host:port>', 'on the new machine'],
      ['machine admin allow <machine> -- <command>', 'allow a command'],
      ...(startupEnabled ? [] : [STARTUP_STEP]),
    ])
  );
}
