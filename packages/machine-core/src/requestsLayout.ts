import { lifeWord } from './lifeStatus.js';
import { askRisk, askSummary, type CallerAsk } from './callerAsk.js';
import { describeInput, type InputDeclaration } from './inputDeclaration.js';
import { declarationFlags } from './stdinInput.js';
import { fieldRules, ROW_FIELDS } from './inputFields.js';
import type { ReadNotice } from './aliasReading.js';
import { allowCommand, describeHistory, type HistoryEntry, type PendingGroup, type WaitingRequest } from './requests.js';
import type { PolicyMode } from './policy.js';

// The human layout of `machine requests` (local, `<machine>`, `--all`, `--history`): pure text, no I/O, no clock. A header with the counts, one
// section per kind (WAITING, REFUSED: the words of lifeStatus.ts, the page prints the same), each request one aligned table row, at most one line of actions under a section, and a `Notes:` footer of at
// most 3 short lines. No line is wider than REQUESTS_WIDTH and every character is printable ASCII. `--json` is another document and never goes through here.

export const REQUESTS_WIDTH = 100;
export const MAX_NOTES = 3;

const INDENT = 2;
const GAP = 2;
/** The last column (the command) never gets less than this, so that the fixed columns are cut before it. */
const MIN_LAST_COLUMN = 24;

export interface RequestsLayoutInput {
  machine: { name: string; policyMode: PolicyMode };
  /** The machine listed is NOT the one that prints it (the admin machine asked a peer). */
  remote: boolean;
  /** Admin mode: the admin key is on the machine that prints this. */
  adminKeyHere: boolean;
  /** Epoch seconds on the printing machine. The times of the rows are already on its clock. */
  now: number;
  waiting: WaitingRequest[];
  pending: PendingGroup[];
  pendingTotal: number;
  allowedNow: number;
  /** Refusals left out of `pending` and `notices` because they are old (refusalAge.ts): said in one line with the flag that shows them. */
  oldHidden?: { count: number; keepDays: number };
  logPresent: boolean;
  /** Show the whole command (wrapped) and the exact allow command of every row. */
  full: boolean;
  /** `5 min ago`. */
  age: (at: number, now: number) => string;
  /** The platform of the listed machine when it is known (a local view); unknown for a peer. */
  targetPlatform?: 'windows' | 'posix';
  /** The last note, kept only when there is room under the cap (what this listing does not cover). */
  extraNote?: string;
  /** Notices other machines sent (already filtered by visibleNotices): requests held or refused THERE, reported, not verified live. */
  notices?: ReadNotice[];
}

const ascii = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');
const cut = (text: string, width: number): string => (text.length <= width ? text : `${text.slice(0, Math.max(0, width - 3))}...`);
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
/** A line that is not a command to copy: cut at the width rather than overflow. */
const fit = (line: string): string => cut(line, REQUESTS_WIDTH);

const leftText = (seconds: number): string => (seconds >= 60 ? `${Math.ceil(seconds / 60)} min` : `${Math.max(0, Math.ceil(seconds))} s`);

interface Column {
  title: string;
  cells: string[];
  /** The widest a fixed column gets (a longer text is cut with `...`). */
  max?: number;
}

/** Aligned rows under a title row; the LAST column takes the rest of the width, cut with `...` or, in full mode, wrapped under itself. */
function table(columns: Column[], full: boolean): string[] {
  const fixed = columns.slice(0, -1);
  const last = columns[columns.length - 1] as Column;
  const widths = fixed.map((c) => Math.min(c.max ?? 16, Math.max(c.title.length, ...c.cells.map((cell) => cell.length))));
  const lead = INDENT + widths.reduce((sum, w) => sum + w + GAP, 0);
  const lastWidth = Math.max(MIN_LAST_COLUMN, REQUESTS_WIDTH - lead);
  const pad = (parts: string[]): string => parts.map((p, i) => cut(p, widths[i] as number).padEnd((widths[i] as number) + GAP)).join('');
  // Titles are written in natural case and shown in capitals, as the section names are.
  const lines = [`${' '.repeat(INDENT)}${pad(fixed.map((c) => c.title.toUpperCase()))}${last.title.toUpperCase()}`];
  for (let row = 0; row < last.cells.length; row++) {
    const start = `${' '.repeat(INDENT)}${pad(fixed.map((c) => c.cells[row] as string))}`;
    const text = last.cells[row] as string;
    if (!full || text.length <= lastWidth) {
      lines.push(`${start}${cut(text, lastWidth)}`.trimEnd());
      continue;
    }
    const chunks = wrap(text, lastWidth);
    lines.push(`${start}${chunks[0] as string}`.trimEnd());
    for (const chunk of chunks.slice(1)) {
      lines.push(`${' '.repeat(lead)}${chunk}`.trimEnd());
    }
  }
  return lines;
}

/** Cuts at a space when there is one in the last quarter of the chunk, else at the width. */
function wrap(text: string, width: number): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > width) {
    const space = rest.lastIndexOf(' ', width);
    const at = space > width * 0.75 ? space + 1 : width;
    chunks.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  chunks.push(rest);
  return chunks;
}

/** The rows of one section that come from notices of other machines: a table labelled with the machine, its exact allow lines, the not-verified note. */
function noticeBlock(kind: 'held' | 'refused', rows: ReadNotice[], input: RequestsLayoutInput): string[] {
  const { now, full } = input;
  const columns: Column[] =
    kind === 'held'
      ? [
          { title: 'Machine', cells: rows.map((n) => n.machineName), max: 14 },
          { title: 'Id', cells: rows.map((n) => n.id.slice(0, 8)), max: 8 },
          { title: 'From', cells: rows.map((n) => n.peerName), max: 14 },
          { title: 'Shell', cells: rows.map((n) => n.shell), max: 6 },
          { title: 'Left', cells: rows.map((n) => leftText((n.deadline ?? now) - now)), max: 8 },
          { title: 'Reported', cells: rows.map((n) => input.age(n.receivedAt, now)), max: 12 },
          { title: 'Command', cells: rows.map((n) => n.command + (n.commandTruncated ? ' [...]' : '')) },
        ]
      : [
          { title: 'Machine', cells: rows.map((n) => n.machineName), max: 14 },
          { title: 'From', cells: rows.map((n) => n.peerName), max: 14 },
          { title: 'Shell', cells: rows.map((n) => n.shell), max: 6 },
          { title: 'Reported', cells: rows.map((n) => input.age(n.receivedAt, now)), max: 12 },
          { title: 'Command', cells: rows.map((n) => n.command + (n.commandTruncated ? ' [...]' : '')) },
        ];
  const lines = ['  reported by the other machines:', ...table(columns, full)];
  lines.push(...expansionLines(rows));
  lines.push(...askLines(rows.map((n) => ({ id: n.id, ask: n.ask, where: n.machineName }))));
  lines.push(...stdinFactLines(rows.flatMap((n) => (n.inputDecl === undefined ? [] : [{ id: n.id.slice(0, 8), decl: n.inputDecl, where: n.machineName }]))));
  lines.push(...fieldListLines(rows.map((n) => ({ label: `${n.id.slice(0, 8)} on ${n.machineName}`, decl: n.inputDecl })), full));
  for (const n of rows) {
    if (n.renewal !== undefined) {
      lines.push(fit(`  renew: ${n.renewal.note} (${n.id.slice(0, 8)} on ${n.machineName}); the Allow replaces ${n.shell} "${n.renewal.entry}" and its counter starts again`));
      lines.push(...renewalExpansionLines(n.renewal.entry, n.renewalExpanded, `${n.id.slice(0, 8)} on ${n.machineName}`));
    }
  }
  // The exact command of a row is for the machine of the row. A command cut at 2048 characters is never offered: allowing the cut text would allow another command.
  const exact = (n: ReadNotice): string => `allow: ${allowCommand(n, { name: n.machineName, policyMode: 'admin' })}`;
  const exactRows = rows.filter((n) => !n.commandTruncated);
  if (full) {
    lines.push(...exactRows.map((n) => `  ${exact(n)}`));
  } else if (rows.length === 1 && exactRows.length === 1 && `  ${exact(rows[0] as ReadNotice)}`.length <= REQUESTS_WIDTH) {
    lines.push(`  ${exact(rows[0] as ReadNotice)}`);
  } else {
    lines.push(fit('  allow: machine admin allow <machine> --shell <shell> -- <command>  (exact: --full or --json)'));
  }
  if (rows.length > exactRows.length) {
    lines.push(fit('  a command cut at 2048 characters has no allow line here: allow it from the page, or read it in full with `machine requests <machine>`'));
  }
  const names = [...new Set(rows.map((n) => n.machineName))].join(', ');
  lines.push(fit(`  reported by ${names} at the time shown, not verified live:`), fit('  unlock the admin key on the page, or `machine requests <machine>`, to confirm'));
  return lines;
}

const who = (g: { peer: string; peerName?: string }): string => ascii(g.peerName ?? g.peer.slice(0, 8));

function allowTemplate(machine: { name: string; policyMode: PolicyMode }): string {
  return machine.policyMode === 'local' ? 'machine policy allow --shell <shell> -- <command>' : `machine admin allow ${machine.name} --shell <shell> -- <command>`;
}

/** ONE line of actions under a section: the exact command when the section has one row (and it fits), else the template. */
/**
 * What the CALLER asked for each held request (decision 96), apart from the owner's choice: one line, text escaped (T-42), and a warning line when the ask is
 * permanent or large. Nothing is applied: the `allow` command that follows only suggests it.
 */
function askLines(rows: Array<{ id: string; ask: CallerAsk | undefined; where?: string }>): string[] {
  const lines: string[] = [];
  for (const row of rows) {
    if (row.ask === undefined) {
      continue;
    }
    const at = `${row.id.slice(0, 8)}${row.where !== undefined ? ` on ${row.where}` : ''}`;
    lines.push(fit(`  asked by the caller (${at}): ${ascii(askSummary(row.ask))}`));
    const risk = askRisk(row.ask);
    if (risk !== undefined) {
      lines.push(fit(`  [warn] ${at}: ${risk} was asked by the caller, not decided by the owner`));
    }
  }
  return lines;
}

/**
 * The stdin the CALLER declared for a held request, as a warning: the Allow signs an entry that accepts it (user feedback 2026-12-06, "I did not even know there was a
 * STDIN in the allow"). Two lines per request; the declaration line is not cut (it is what the owner reads and copies).
 */
function stdinFactLines(rows: Array<{ id: string; decl: InputDeclaration; where?: string }>): string[] {
  const lines: string[] = [];
  for (const row of rows) {
    const { fields, ...open } = row.decl;
    // A field list is one line per field (fieldListLines), not one long tail of this line.
    lines.push(fit(`  [warn] ${row.id}${row.where !== undefined ? ` on ${row.where}` : ''}: the Allow accepts stdin, asked by the caller, not decided by you`), `    ${describeInput(open)}${fields === undefined ? '' : ', listed fields only'}`);
  }
  return lines;
}

/** The closed field list of each row that declares one: the first fields and a count, all of them in full mode. */
function fieldListLines(rows: Array<{ label: string; decl: InputDeclaration | undefined }>, full: boolean): string[] {
  return rows.flatMap(({ label, decl }) => {
    if (decl?.fields === undefined) {
      return [];
    }
    const all = fieldRules(decl.fields);
    const shown = full ? all : all.slice(0, ROW_FIELDS);
    const rest = all.length - shown.length;
    const lines = shown.flatMap((f) => (full ? wrap(ascii(f.text), REQUESTS_WIDTH - 4).map((l) => `    ${l}`.trimEnd()) : [fit(`    ${ascii(f.text)}`)]));
    return [fit(`  allowed fields of ${label}:`), ...lines, ...(rest === 0 ? [] : [`    +${rest} more fields (--full)`])];
  });
}

/**
 * The payload a held request carries (decision 114, D1): its size and hash, and the payload itself escaped when the daemon of this machine handed it over. The owner reads
 * it BEFORE signing: the entry that allows it declares what such a payload may contain.
 */
// A command that uses a command alias shows what it expands to, under the table (the alias form stays the one to allow).
// No definition for it in the policy read: the line is the note instead of nothing (the reader must not think the alias is harmless).
function expansionLines(rows: Array<{ command: string; expanded?: string; expansionNote?: string }>): string[] {
  const lines: string[] = [];
  for (const row of rows) {
    if (row.expanded !== undefined) {
      // never cut (an expansion is what the owner allows): wrapped under itself, in default and full mode
      const one = `  ${ascii(row.command)}  expands to:  ${ascii(row.expanded)}`;
      if (one.length <= REQUESTS_WIDTH) {
        lines.push(one);
        continue;
      }
      lines.push(...wrap(`  ${ascii(row.command)}  expands to:`, REQUESTS_WIDTH).map((l) => l.trimEnd()));
      lines.push(...wrap(ascii(row.expanded), REQUESTS_WIDTH - 4).map((l) => `    ${l}`.trimEnd()));
    } else if (row.expansionNote !== undefined) {
      lines.push(fit(`  [warn] ${ascii(row.expansionNote)}`));
    }
  }
  return lines;
}

// The entry a renewal replaces, when it is written with aliases: what it stands for, computed at read time (a line of its own: the renew line is already at the width).
function renewalExpansionLines(entry: string, expanded: string | undefined, where: string): string[] {
  return expanded === undefined ? [] : [fit(`  renew entry "${ascii(entry)}" (${where}) expands to:  ${ascii(expanded)}`)];
}

function inputLines(rows: WaitingRequest[], full: boolean): string[] {
  const lines: string[] = [];
  for (const row of rows) {
    if (row.input === undefined) {
      continue;
    }
    const id = row.id.slice(0, 8);
    lines.push(fit(`  stdin of ${id}: ${row.input.bytes} bytes, sha256 ${row.input.sha256.slice(0, 16)}...`));
    if (row.inputDecl !== undefined) {
      lines.push(...stdinFactLines([{ id, decl: row.inputDecl }]));
      lines.push(...fieldListLines([{ label: id, decl: row.inputDecl }], full));
      // not cut: the families are what the owner copies
      lines.push(row.inputDecl.fields === undefined ? `  add to the allow command: ${declarationFlags(row.inputDecl)}` : fit('  the field list has no allow flag: sign from the Requests page or a manifest (machine batch-allow)'));
    } else {
      lines.push(fit('  no input rule declared by the caller (an older caller or log line): write --stdin text|json --stdin-chars <families> yourself (machine admin allow --help)'));
    }
    if (row.inputPreview === undefined) {
      lines.push(fit('  the payload is kept in the memory of the daemon that holds the request (lost with it): ask there with `machine requests`, it is not in the audit log'));
      continue;
    }
    lines.push(fit(`    ${ascii(row.inputPreview.text)}${row.inputPreview.cut ? ' [cut: the first 4 KiB]' : ''}`));
  }
  return lines;
}

function allowLines(rows: Array<Pick<WaitingRequest, 'shell' | 'command' | 'ask' | 'inputDecl'>>, input: RequestsLayoutInput): string[] {
  const { machine, full } = input;
  if (full) {
    return rows.map((r) => `  allow: ${allowCommand(r, machine)}`);
  }
  const only = rows.length === 1 ? rows[0] : undefined;
  if (only !== undefined) {
    const exact = `  allow: ${allowCommand(only, machine)}`;
    if (exact.length <= REQUESTS_WIDTH) {
      return [exact];
    }
    return [fit(`  allow: ${allowTemplate(machine)}  (long command: --full)`)];
  }
  return [fit(`  allow: ${allowTemplate(machine)}  (exact: --full or --json)`)];
}

function shellNote(input: RequestsLayoutInput): string | undefined {
  const usesCmd = [...input.waiting, ...input.pending].some((r) => r.shell === 'cmd');
  if (!usesCmd || input.targetPlatform === 'windows') {
    return undefined;
  }
  return `cmd is a Windows shell: Linux/macOS needs --shell sh (peer connect ${input.machine.name} --shell sh)`;
}

function notes(input: RequestsLayoutInput): string[] {
  const { machine } = input;
  const out: string[] = [];
  const shell = shellNote(input);
  if (shell !== undefined) {
    out.push(shell);
  }
  if (input.waiting.length === 0 && (input.notices ?? []).some((n) => n.state === 'held')) {
    out.push('deny: machine requests <MACHINE> --deny <id> [--reason <text>] (MACHINE column; no passphrase)');
  }
  if (input.waiting.length > 0) {
    out.push(
      input.remote
        ? `deny: machine requests ${machine.name} --deny <id> [--reason <text>] (no passphrase)`
        : 'deny: machine requests --deny <id> [--reason <text>] (no passphrase)',
    );
  }
  if (input.waiting.length > 0 || input.pending.length > 0) {
    if (machine.policyMode === 'local') {
      out.push(`mode local: allow ON ${machine.name}, it asks its local passphrase (\`--peer <machine>\` limits it to one peer)`);
    } else if (input.remote) {
      out.push(`allow signs a policy: ${machine.name} gets it at once if reachable, else via the relay inbox`);
    } else if (input.adminKeyHere) {
      out.push('allow adds the command to the default list: every peer may then run it');
    } else {
      out.push('allow adds it to the default list for every peer: run it on the admin machine');
    }
  }
  if (input.extraNote !== undefined) {
    out.push(input.extraNote);
  }
  return out.slice(0, MAX_NOTES).map(fit);
}

export function layoutRequests(raw: RequestsLayoutInput): string[] {
  // Whatever a peer wrote is reduced to printable ASCII before anything else: the allow commands are built from it too.
  const input: RequestsLayoutInput = {
    ...raw,
    machine: { ...raw.machine, name: ascii(raw.machine.name) },
    waiting: raw.waiting.map((w) => ({ ...w, shell: ascii(w.shell), command: ascii(w.command), ...(w.peerName !== undefined ? { peerName: ascii(w.peerName) } : {}) })),
    notices: (raw.notices ?? []).map((n) => ({ ...n, machineName: ascii(n.machineName), peerName: ascii(n.peerName), shell: ascii(n.shell) as ReadNotice['shell'], command: ascii(n.command) })),
    pending: raw.pending.map((g) => ({ ...g, shell: ascii(g.shell), command: ascii(g.command), ...(g.peerName !== undefined ? { peerName: ascii(g.peerName) } : {}) })),
  };
  const { machine, now, waiting, pending, pendingTotal } = input;
  const notices = input.notices ?? [];
  const heldNotices = notices.filter((n) => n.state === 'held');
  const refusedNotices = notices.filter((n) => n.state === 'refused');
  const name = ascii(machine.name);
  const counts = [
    waiting.length > 0 ? `${waiting.length} ${lifeWord('waiting').toLowerCase()}` : 'nothing waiting',
    pendingTotal > 0 ? `${pendingTotal} refused (not allowed)` : 'no refused request',
    ...(notices.length > 0 ? [`${notices.length} reported by other machines`] : []),
  ];
  const lines: string[] = [fit(`${name} (${machine.policyMode} mode): ${counts.join(', ')}`)];

  if (waiting.length > 0 || heldNotices.length > 0) {
    lines.push('', `${lifeWord('waiting').toUpperCase()}  (the caller is connected and waits: answer before the time left runs out)`);
    if (waiting.length > 0) {
      lines.push(
        ...table(
          [
            { title: 'Id', cells: waiting.map((w) => w.id.slice(0, 8)), max: 8 },
            { title: 'From', cells: waiting.map(who), max: 14 },
            { title: 'Shell', cells: waiting.map((w) => ascii(w.shell)), max: 6 },
            { title: 'Left', cells: waiting.map((w) => leftText(w.deadline - now)), max: 8 },
            { title: 'Asked', cells: waiting.map((w) => input.age(w.since, now)), max: 12 },
            { title: 'Command', cells: waiting.map((w) => ascii(w.command)) },
          ],
          input.full,
        ),
      );
      // A held request that waits for the renewal of an entry says so, names the entry, and tells how the Allow replaces it.
      for (const w of waiting) {
        if (w.renewal !== undefined) {
          lines.push(fit(`  renew: ${w.renewal.note} (${w.id.slice(0, 8)}); the Allow replaces ${ascii(w.shell)} "${ascii(w.renewal.entry)}" and its counter starts again`));
          lines.push(...renewalExpansionLines(w.renewal.entry, w.renewalExpanded, w.id.slice(0, 8)));
        }
      }
      lines.push(...expansionLines(waiting));
      lines.push(...askLines(waiting.map((w) => ({ id: w.id, ask: w.ask }))));
      lines.push(...inputLines(waiting, input.full));
      lines.push(...allowLines(waiting, input));
    }
    if (heldNotices.length > 0) {
      lines.push(...noticeBlock('held', heldNotices, input));
    }
  }

  if (pending.length > 0 || refusedNotices.length > 0) {
    lines.push('', `${'Refused'.toUpperCase()}  (not allowed, newest first)`);
    if (pending.length > 0) {
      lines.push(
        ...table(
          [
            { title: 'From', cells: pending.map(who), max: 14 },
            { title: 'Shell', cells: pending.map((g) => ascii(g.shell)), max: 6 },
            { title: 'Times', cells: pending.map((g) => String(g.count)), max: 6 },
            { title: 'Last', cells: pending.map((g) => input.age(g.lastSeen, now)), max: 12 },
            { title: 'Command', cells: pending.map((g) => ascii(g.command)) },
          ],
          input.full,
        ),
      );
      lines.push(...expansionLines(pending));
      lines.push(...fieldListLines(pending.map((g) => ({ label: `"${ascii(g.command)}"`, decl: g.inputDecl })), input.full));
      lines.push(...allowLines(pending, input));
      if (pendingTotal > pending.length) {
        lines.push(`  [info] showing ${pending.length} of ${pendingTotal} (the newest): --limit <n> shows more`);
      }
    }
    if (refusedNotices.length > 0) {
      lines.push(...noticeBlock('refused', refusedNotices, input));
    }
  }

  if (waiting.length === 0 && pending.length === 0 && notices.length === 0 && !input.logPresent) {
    lines.push('', '  no audit log yet: no request ever reached it');
  }
  if (input.allowedNow > 0) {
    lines.push('', fit(`  ${input.allowedNow} earlier ${plural(input.allowedNow, 'request is', 'requests are')} allowed now and not listed`));
  }

  const hidden = input.oldHidden;
  if (hidden !== undefined && hidden.count > 0) {
    lines.push('', fit(`  ${hidden.count} ${plural(hidden.count, 'refusal', 'refusals')} older than ${hidden.keepDays} ${plural(hidden.keepDays, 'day', 'days')} hidden (--include-old shows ${plural(hidden.count, 'it', 'them')})`));
  }

  const footer = notes(input);
  if (footer.length > 0) {
    lines.push('', 'Notes:', ...footer.map((n) => `  - ${n}`).map(fit));
  }
  return lines;
}

export interface HistoryLayoutInput {
  machineName: string;
  now: number;
  history: HistoryEntry[];
  historyTotal: number;
  logPresent: boolean;
  full: boolean;
  /** `21:55 (5 min ago)`. */
  when: (at: number, now: number) => string;
  /** What the list does not cover (this machine only, where the others are read): the one note. */
  limitation: string;
}

export function layoutHistory(input: HistoryLayoutInput): string[] {
  const { history, historyTotal } = input;
  const name = ascii(input.machineName);
  const lines: string[] = [];
  if (history.length === 0) {
    lines.push(fit(`${name}: history, ${input.logPresent ? 'no entry matches' : 'no entry (no audit log yet: no request ever reached it)'}`));
  } else if (historyTotal > history.length) {
    lines.push(fit(`${name}: history, last ${history.length} of ${historyTotal} entries, oldest first (--limit <n> or --since change the window)`));
  } else {
    lines.push(`${name}: history, ${history.length} ${plural(history.length, 'entry', 'entries')}, oldest first`);
  }
  if (history.length > 0) {
    lines.push(
      '',
      ...table(
        [
          { title: 'When', cells: history.map((h) => input.when(h.at, input.now)), max: 30 },
          { title: 'From', cells: history.map((h) => ascii(h.peerName ?? (h.peer === undefined ? '-' : h.peer.slice(0, 8)))), max: 14 },
          { title: 'Kind', cells: history.map((h) => ascii(h.kind)), max: 8 },
          { title: 'What', cells: history.map((h) => `${h.verified ? '' : '[UNVERIFIED] '}${ascii(describeHistory(h))}`) },
        ],
        input.full,
      ),
    );
  }
  lines.push('', 'Notes:', fit(`  - ${input.limitation}`));
  return lines;
}
