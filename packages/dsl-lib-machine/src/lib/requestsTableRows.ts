import type { AllowSetItem } from '../components/requestRows.js';
import type { PendingRequestRow } from '../components/requestRows.js';
import type { HeldRequestRow } from '../components/requestRows.js';
import type { ProgressRecord } from './allowProgress.js';
import type { ActorSampleRow } from './actorSample.js';
import { entriesLeft } from './allowSetFlow.js';
import { hiddenKey, isHiddenRequest, type HiddenMap } from './hiddenRequests.js';
import { typeText, type RequestEntry } from './requestsTable.js';

// The rows of the unified table of the Requests page and what is computed from them without a screen: the row model, its keys and the rows of every source (held, refused, sets).

export type Capability = { available: boolean; machine: { uuid: string; name: string }; note: string; /** MACH-161: replaces `note` on a set card when no admin command exists for sets (policy mode local). */ setNote?: string };

/** The requests refused on ONE machine (nobody waits): the machine, whether Allow is offered for it, and the rows. */
export interface RefusedGroup {
  machine: { uuid: string; name: string };
  allow: Capability;
  rows: PendingRequestRow[];
}

export type Src =
  | { kind: 'held'; row: HeldRequestRow; target: { uuid: string; name: string } | undefined; left: number; answered: boolean }
  | { kind: 'refused'; row: PendingRequestRow; group: RefusedGroup }
  | { kind: 'set'; item: AllowSetItem; left: number; answered: boolean };

export type TableRow = RequestEntry & {
  rowId: string;
  /** Sort keys: what a click on State and on Asked orders by. */
  asked: number;
  stateRank: number;
  typeLabel: string;
  expired: boolean;
  /** Fields the actions column reads (`condition`, `enabledWhen`). */
  showAllow: boolean;
  showDeny: boolean;
  /** A refused row that is a notice reported by another machine: only it can be dismissed (it leaves notices.json). */
  showDismiss: boolean;
  allowable: boolean;
  /** Why Allow is off for this row when the machine cannot sign (its note); empty: the generic reason. */
  allowOff: string;
  denyable: boolean;
  isSet: boolean;
  /** A live selection box only when an action can be taken on the row (Allow, or Deny / Hide): the table reads it as its selectable condition. */
  selectable: boolean;
  /** The plain reason of a row without a live selection box (the table shows it as the tooltip of the disabled box); empty when the row is selectable. */
  whyNot: string;
  src: Src;
  /** MACH-329: set on a row whose request carries a SAMPLE actor (data scenario): how the A/B draws it. Such a row is never signed nor sent. */
  sample?: ActorSampleRow;
};

/** The tooltip of the disabled box of a row nothing can be done with (one text for every such row). */
export const NOT_SELECTABLE_REASON = 'Nothing can be done with this row: it ended or is already being answered.';

export const REFUSED_ID = 'refused\u0000';

export const refusedKey = (machineUuid: string, r: PendingRequestRow): string => hiddenKey({ machine: machineUuid, peer: r.peer, shell: r.shell, command: r.command });

/** The machine a held row is on: its own, else the one of this page. */
export const machineOfRow = (r: HeldRequestRow, allow: Capability | undefined): { uuid: string; name: string } => r.machine ?? (allow as Capability).machine;

/** The machine reference of a held row for the batch dialog: 'self' for the rows of this machine. */
export const refOfRow = (r: HeldRequestRow): string => r.machine?.uuid ?? 'self';

// Short on purpose (a narrow column): whole minutes while there are many, seconds only in the last minute.
export const leftText = (seconds: number): string => (seconds <= 0 ? 'expired' : seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min left` : seconds >= 60 ? `${Math.floor(seconds / 60)} min left` : `${seconds} s left`);

const COMMON = { stateRank: 0, expired: false, showAllow: false, showDeny: false, showDismiss: false, allowable: false, allowOff: '', denyable: false, isSet: false, selectable: false, whyNot: '' };

export interface RowsInput {
  /** The held rows to show (the answered ones that left are already removed). */
  held: HeldRequestRow[];
  refused: RefusedGroup[];
  sets: readonly AllowSetItem[];
  allow: Capability | undefined;
  /** The Allow records by held request id: a request with one is "answered". */
  records: Readonly<Record<string, { record: ProgressRecord | undefined } | undefined>>;
  hidden: HiddenMap;
  allowedRefused: ReadonlySet<string>;
  undelivered: Readonly<Record<string, unknown>>;
  setsAnswered: ReadonlySet<string>;
  /** The sets whose Allow runs (signed, the machine has not answered yet): the row stays, its actions are gone. */
  setsActive: Readonly<Record<string, AllowSetItem>>;
  /** Whether the owner has something ticked in a set (an entry or a definition): the Allow of the row and of the bar signs it. Absent: what the page proposes. */
  hasSelection?: (item: AllowSetItem) => boolean;
  /** When the held rows arrived: the countdown of a row without its own start. */
  fetchedAt: number;
  elapsedSince: (from: number) => number;
}

function heldRows(i: RowsInput): TableRow[] {
  return i.held.map((r): TableRow => {
    const at = r.fetchedAtMs ?? i.fetchedAt;
    const left = Math.max(0, r.secondsLeft - i.elapsedSince(at));
    const isAnswered = i.records[r.id]?.record !== undefined;
    const rowCanAllow = r.canAllow ?? i.allow?.available === true;
    const target = rowCanAllow ? r.machine ?? i.allow?.machine : undefined;
    const askedAtMs = r.askedSecondsAgo !== undefined ? at - r.askedSecondsAgo * 1000 : r.reportedAt !== undefined ? r.reportedAt * 1000 : undefined;
    const id = `held\u0000${refOfRow(r)}\u0000${r.id}`;
    return {
      ...COMMON,
      key: id,
      rowId: id,
      kind: 'single',
      state: isAnswered ? 'answered' : 'waiting',
      from: r.peerText,
      to: r.machine?.name ?? r.targetName ?? i.allow?.machine.name ?? '',
      shell: r.shell,
      command: r.command,
      // The search of the table finds a command by its actor too.
      ...(r.actorSample !== undefined ? { searchText: `${r.command}\n${r.actorSample.actor}` } : {}),
      timesText: '1 time',
      askedAtMs,
      askedFallback: r.askedText,
      canAllow: rowCanAllow,
      asked: askedAtMs ?? 0,
      stateRank: isAnswered ? 1 : 0,
      typeLabel: typeText({ kind: 'single' }),
      expired: !isAnswered && left <= 0,
      showAllow: !isAnswered,
      showDeny: !isAnswered,
      allowable: !isAnswered && rowCanAllow && left > 0,
      allowOff: rowCanAllow ? '' : r.allowOffNote ?? i.allow?.note ?? '',
      denyable: !isAnswered && left > 0,
      isSet: false,
      src: { kind: 'held', row: r, target, left, answered: isAnswered },
    };
  });
}

function refusedRows(i: RowsInput): TableRow[] {
  const out: TableRow[] = [];
  for (const group of i.refused) {
    for (const r of group.rows) {
      const key = refusedKey(group.machine.uuid, r);
      if (i.allowedRefused.has(key) || isHiddenRequest(i.hidden, key, r.lastSeenAt)) {
        continue;
      }
      const rowCanAllow = r.canAllow ?? group.allow.available;
      const kept = i.undelivered[key] !== undefined;
      out.push({
        ...COMMON,
        key,
        rowId: key,
        kind: 'single',
        state: kept ? 'answered' : 'refused',
        from: r.peerText,
        to: group.machine.name,
        shell: r.shell,
        command: r.command,
        timesText: r.countText,
        askedAtMs: r.lastSeenAt === undefined ? undefined : r.lastSeenAt * 1000,
        askedFallback: r.lastSeenText,
        canAllow: rowCanAllow,
        asked: r.lastSeenAt === undefined ? 0 : r.lastSeenAt * 1000,
        stateRank: kept ? 1 : 2,
        typeLabel: typeText({ kind: 'single' }),
        showAllow: !kept,
        showDeny: !kept && r.notice === undefined,
        showDismiss: !kept && r.notice !== undefined,
        allowable: !kept && rowCanAllow,
        allowOff: rowCanAllow ? '' : group.allow.note,
        denyable: !kept,
        src: { kind: 'refused', row: r, group },
      });
    }
  }
  return out;
}

function setRows(i: RowsInput): TableRow[] {
  // A set whose every entry is already allowed has nothing to decide: like a single request that is allowed, it is not a row (a set whose Allow runs stays: `keptSets`).
  const liveSets = i.sets.filter((s) => !i.setsAnswered.has(s.set.id) && (entriesLeft(s.set.entries).length > 0 || (s.set.proposedAliases ?? []).some((a) => a.pickable)));
  const keptSets = Object.values(i.setsActive).filter((a) => !i.setsAnswered.has(a.set.id) && !liveSets.some((s) => s.set.id === a.set.id));
  return [...liveSets, ...keptSets].map((item): TableRow => {
    const left = Math.max(0, item.set.secondsLeft - i.elapsedSince(item.fetchedAtMs));
    const isAnswered = i.setsActive[item.set.id] !== undefined;
    const askedAtMs = item.set.askedSecondsAgo === undefined ? undefined : item.fetchedAtMs - item.set.askedSecondsAgo * 1000;
    const id = `set\u0000${item.machineRef}\u0000${item.set.id}`;
    return {
      ...COMMON,
      key: id,
      rowId: id,
      kind: 'set',
      state: isAnswered ? 'answered' : 'waiting',
      from: item.set.peerText,
      to: item.set.machine.name,
      shell: '',
      command: item.set.name,
      commandCount: entriesLeft(item.set.entries).length,
      commandTotal: item.set.entries.length,
      searchText: [item.set.name, item.set.tool ?? '', ...entriesLeft(item.set.entries).map((e) => e.text)].join('\n'),
      timesText: '1 time',
      askedAtMs,
      askedFallback: '',
      canAllow: item.canAllow,
      asked: askedAtMs ?? 0,
      stateRank: isAnswered ? 1 : 0,
      typeLabel: typeText({ kind: 'set', commandCount: item.set.entries.length }),
      expired: !isAnswered && left <= 0,
      isSet: true,
      showAllow: !isAnswered,
      showDeny: !isAnswered,
      // Allow (the row icon and the bar) signs what is ticked in the open row: nothing ticked, nothing to sign.
      allowable: !isAnswered && item.canAllow && left > 0 && (i.hasSelection?.(item) ?? item.set.entries.some((e) => e.selected)),
      allowOff: item.canAllow ? '' : item.allowNote,
      denyable: !isAnswered && left > 0,
      src: { kind: 'set', item, left, answered: isAnswered },
    };
  });
}

/** Every row of the table: the held requests, then the refused ones, then the sets. */
export const buildRows = (i: RowsInput): TableRow[] => [...heldRows(i), ...refusedRows(i), ...setRows(i)].map((r) => { const selectable = r.allowable || r.denyable; return { ...r, selectable, whyNot: selectable ? '' : r.allowOff || NOT_SELECTABLE_REASON }; });

/** The keys of allowed refused rows that a fresh list still carries (the machine has not caught up: the row stays gone); the others are forgotten, so a new refusal of the same command shows again. The same set when nothing is forgotten. */
export function forgetConfirmedAllowed(allowed: ReadonlySet<string>, listed: ReadonlySet<string>): ReadonlySet<string> {
  const kept = [...allowed].filter((k) => listed.has(k));
  return kept.length === allowed.size ? allowed : new Set(kept);
}
