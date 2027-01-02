import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import { inMachines } from './machineFilter.js';
import { declarationFlags } from './inputFlags.js';
import type { PendingRequestRow } from '../components/requestRows.js';
import type { ExpiredRow } from '../components/ExpiredNotices.js';
import type { HeldRequestRow } from '../components/requestRows.js';
import { askAllowFlags, type CallerAsk } from './callerAsk.js';

// Request notices on the Requests page (request-notices.md, phase 2): what OTHER machines reported (a held or refused request) shown without a
// passphrase, as information. No React, no I/O. A notice never grants anything: Allow still signs the exact command for the machine of the row.

/** A notice as the module backend sends it (backend `NoticeRow`). */
export interface NoticeData {
  id: string;
  /** The machine that REPORTED it (uuid) and its name: the label of the row, and the machine Allow signs for. */
  machine: string;
  machineName: string;
  /** Who asked there. */
  peerText: string;
  peer: string;
  shell: string;
  command: string;
  commandTruncated: boolean;
  state: 'held' | 'refused';
  /** A refused one older than the days this machine keeps (decision 212). */
  old?: true;
  secondsLeft: number | null;
  /** Epoch seconds, this machine's clock. */
  receivedAt: number;
  /** The request waits for the renewal of an exhausted or expired entry on that machine. */
  renewal?: WaitingRenewal;
  /** What the caller asked the owner for (held notices): its wish, never applied by itself. */
  ask?: CallerAsk;
  /** The rule the caller declared for stdin (held notices): written into the entry by the Allow. */
  inputDecl?: InputDeclaration;
  /** What the command stands for when it uses a command alias (computed by the daemon from the last policy signed for the machine of the row), or the note that says why there is none: what the Command cell shows after `=`. */
  expanded?: string;
  /** Why there is no expansion although the command uses an alias: shown as a muted note by the Command cell. */
  expansionNote?: string;
  /** What the entry replaced by the renewal stands for (same table, read time). */
  renewalExpanded?: string;
}

export interface RefusedSection {
  machine: { uuid: string; name: string };
  rows: PendingRequestRow[];
}

export interface MergedNotices {
  held: HeldRequestRow[];
  refused: RefusedSection[];
}

const clock = (seconds: number): string => new Date(seconds * 1000).toTimeString().slice(0, 5);

/** What the Reported badge means, in ONE line (its tooltip, and the note of the Details of a card): where the information comes from and that it was not read just now. */
export function noticeNote(machineName: string, receivedAtSeconds: number): string {
  return `Reported by ${machineName} at ${clock(receivedAtSeconds)}, not read just now.`;
}

/**
 * The label of the badge of a notice row, in a table cell and on a card: ONE word, no sentence in the cell (a sentence there read as a fault of the page). What it means is
 * the tooltip of the badge (`noticeNote`).
 */
export function noticeNoteShort(): string {
  return 'Reported';
}

const TRUNCATED_NEXT = 'The command is truncated: Allow is not offered for it. Unlock the admin key on this page to see the whole command.';
export const quote = (command: string): string => (/^[A-Za-z0-9_./:=@%+,-]+$/.test(command) ? command : `"${command.replace(/(["\\$`])/g, '\\$1')}"`);
// A renewal replaces the entry (its text, --renew) with the limits it had; an expired entry cannot give its duration back, the owner writes it.
const limitsFlag = (r: WaitingRenewal): string => (r.reason === 'exhausted' && r.maxCalls !== undefined ? ` --times ${r.maxCalls}` : ' --for <duration>');
const nextFor = (n: NoticeData): string => {
  if (n.commandTruncated) {
    return TRUNCATED_NEXT;
  }
  // No flag says a field list: a command without it would allow any JSON.
  if (n.inputDecl?.fields !== undefined) {
    return 'none: a stdin field list has no flag, sign from the Requests page or a manifest';
  }
  return n.renewal === undefined
    ? `machine admin allow ${n.machineName} --shell ${n.shell}${askAllowFlags(n.ask)}${n.inputDecl !== undefined ? ` ${declarationFlags(n.inputDecl)}` : ''} -- ${quote(n.command)}`
    : `machine admin allow ${n.machineName} --renew --shell ${n.shell}${askAllowFlags(n.ask) !== '' ? askAllowFlags(n.ask) : limitsFlag(n.renewal)} -- ${quote(n.renewal.entry)}`;
};

/**
 * The machines whose stored notices wait for their live answer (MACH-136): while the FIRST read is expected or running, a machine that has not answered yet. Showing
 * its notices now would flash stale rows that its live list then replaces. Nothing is held when no read can happen (`enabled` false), once a read
 * went through to the end, or when the whole read failed (`error`): a machine whose own read failed is in `answered` and shows its notices as soon as that is known.
 */
export function machinesToHold(input: { peers: ReadonlyArray<{ uuid: string }>; enabled: boolean; readOnce: boolean; error: string | null; answered: readonly string[] }): ReadonlySet<string> {
  if (!input.enabled || input.readOnce || input.error !== null) {
    return new Set();
  }
  return new Set(input.peers.map((p) => p.uuid).filter((uuid) => !input.answered.includes(uuid)));
}

/**
 * The notices to show. Dropped: those about this machine (its own rows are live), those of a machine the page has loaded live (the live view wins:
 * same request id or a request that is gone), those of a machine held until its first answer (`holdMachines`), those outside the machine filter, and a request id
 * repeated by the same machine (the newest stays). `notices` come newest first from the daemon.
 */
export function mergeNotices(input: { notices: NoticeData[]; selfUuid: string | undefined; loadedMachines: ReadonlySet<string>; holdMachines: ReadonlySet<string>; machines: readonly string[]; allowAvailable: boolean }): MergedNotices {
  const held: HeldRequestRow[] = [];
  const sections = new Map<string, RefusedSection>();
  const seen = new Set<string>();
  const seenRefused = new Set<string>();
  for (const n of input.notices) {
    if (n.machine === input.selfUuid || input.loadedMachines.has(n.machine) || input.holdMachines.has(n.machine) || !inMachines(input.machines, n.machine)) {
      continue;
    }
    const key = `${n.machine}\u0000${n.id}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const note = noticeNote(n.machineName, n.receivedAt);
    const noteShort = noticeNoteShort();
    const canAllow = input.allowAvailable && !n.commandTruncated;
    const machine = { uuid: n.machine, name: n.machineName };
    if (n.state === 'held') {
      held.push({
        id: n.id,
        peerText: n.peerText,
        peer: n.peer,
        shell: n.shell,
        command: n.command,
        secondsLeft: n.secondsLeft ?? 0,
        askedText: '',
        reportedAt: n.receivedAt,
        countText: 'waiting now',
        nextCommand: nextFor(n),
        nextWhere: '',
        machine,
        canAllow,
        note,
        noteShort,
        commandTruncated: n.commandTruncated,
        ...(n.renewal !== undefined ? { renewal: n.renewal } : {}),
        ...(n.ask !== undefined ? { ask: n.ask } : {}),
        ...(n.inputDecl !== undefined ? { inputDecl: n.inputDecl } : {}),
        ...(n.expanded !== undefined ? { expanded: n.expanded } : {}),
        ...(n.expansionNote !== undefined ? { expansionNote: n.expansionNote } : {}),
        ...(n.renewalExpanded !== undefined ? { renewalExpanded: n.renewalExpanded } : {}),
      });
      continue;
    }
    // The table keys a refused row by machine, peer, shell and command: the same command reported under two request ids shows once (the newest, notices come newest first).
    const refusedKey = `${n.machine}\u0000${n.peer}\u0000${n.shell}\u0000${n.command}`;
    if (seenRefused.has(refusedKey)) {
      continue;
    }
    seenRefused.add(refusedKey);
    const section = sections.get(n.machine) ?? { machine, rows: [] };
    sections.set(n.machine, section);
    section.rows.push({
      ...(n.old ? { old: n.old } : {}),
      peerText: n.peerText,
      peer: n.peer,
      shell: n.shell,
      command: n.command,
      ...(n.expanded !== undefined ? { expanded: n.expanded } : {}),
      ...(n.expansionNote !== undefined ? { expansionNote: n.expansionNote } : {}),
      ...(n.renewalExpanded !== undefined ? { renewalExpanded: n.renewalExpanded } : {}),
      // The caller's stdin rule: without it the Allow signs an entry that declares no input and the next run ends `input-not-allowed`.
      ...(n.inputDecl !== undefined ? { inputDecl: n.inputDecl } : {}),
      countText: 'reported',
      firstSeenText: clock(n.receivedAt),
      lastSeenText: clock(n.receivedAt),
      lastSeenAt: n.receivedAt,
      nextCommand: nextFor(n),
      nextWhere: '',
      canAllow,
      note,
      noteShort,
      commandTruncated: n.commandTruncated,
      // What Dismiss names (decision 100): the machine that reported it and the request id.
      notice: { machine: n.machine, id: n.id },
    });
  }
  return { held, refused: [...sections.values()] };
}

/**
 * The expired notices to show (decision 100): held requests past their deadline with no end notice. Dropped: those outside the machine filter and a request id
 * repeated by the same machine. Not dropped when the machine was loaded live: the live view lists what is held now, an expired notice is a stale row to dismiss.
 */
export function mergeExpired(input: { expired: NoticeData[]; machines: readonly string[] }): ExpiredRow[] {
  const seen = new Set<string>();
  const rows: ExpiredRow[] = [];
  for (const n of input.expired) {
    if (!inMachines(input.machines, n.machine)) {
      continue;
    }
    const key = `${n.machine}\u0000${n.id}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rows.push({ id: n.id, machine: { uuid: n.machine, name: n.machineName }, peerText: n.peerText, shell: n.shell, command: n.command, ...(n.expanded !== undefined ? { expanded: n.expanded } : {}), ...(n.expansionNote !== undefined ? { expansionNote: n.expansionNote } : {}), commandTruncated: n.commandTruncated, note: `reported by ${n.machineName} at ${clock(n.receivedAt)}; its deadline passed and no end notice came` });
  }
  return rows;
}
