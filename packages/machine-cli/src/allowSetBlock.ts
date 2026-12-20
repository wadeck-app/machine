import { describeInput, printable, shortDigest, type AdminSetView, type SetEntryPlan, type SetEntryStatus } from '@wadeck-app/machine-core';
import { relativeText } from './humanTime.js';

// The text of a set that waits for the owner (allow-set-request.md): the block `machine requests <machine>` prints and the table `machine admin allow-set`
// reads before it signs. Every entry is shown as it would be signed (JSON-quoted exact text or typed template), printable ASCII, 100 columns at most.
// Display data of the caller (names, reasons) is reduced to printable ASCII a second time here: it is never trusted, never interpreted.

export const WIDTH = 100;

export const STATUS_TEXT: Record<SetEntryStatus, string> = {
  new: 'new',
  renew: 'renew (expired)',
  'already-allowed': 'already allowed',
  different: 'different (see note)',
  refused: 'refused',
  declined: 'declined',
};

/** Cuts a text into lines of at most `width` characters (on spaces when it can, else hard), each one indented. Nothing is dropped. */
export function wrapText(text: string, width: number, indent: string): string[] {
  const room = Math.max(10, width - indent.length);
  const out: string[] = [];
  let rest = text;
  while (rest.length > room) {
    const cut = rest.lastIndexOf(' ', room);
    const at = cut > room / 2 ? cut : room;
    out.push(`${indent}${rest.slice(0, at)}`);
    rest = rest.slice(at).replace(/^ /, '');
  }
  out.push(`${indent}${rest}`);
  return out;
}

const short = (id: string): string => id.slice(0, 8);

/** One entry as the owner reads it: number, shell, the exact text, then the lifetime hint and the status; flags and notes on the lines under it. */
export function entryLines(p: SetEntryPlan, indent: string): string[] {
  const typed = p.kind === 'typed' ? '  [typed]' : '';
  const input = p.stdin === undefined ? '' : `  [${describeInput(p.stdin)}]`;
  const head = `${indent}${p.index}. ${p.shell}  `;
  const tail = `${typed}${input}  ${p.hintText}  [${STATUS_TEXT[p.status]}]`;
  const text = JSON.stringify(printable(p.text, 512));
  const lines: string[] = [];
  if (head.length + text.length + tail.length <= WIDTH) {
    lines.push(`${head}${text}${tail}`);
  } else {
    // The status ends the line and must never be cut (a stdin rule and a long status can pass 100 columns): wrap, never slice.
    const first = `${head.trimEnd()}${tail}`;
    if (first.length <= WIDTH) lines.push(first);
    else lines.push(...wrapText(`${p.index}. ${p.shell}${tail}`, WIDTH, `${indent}  `));
    lines.push(...wrapText(text, WIDTH, `${indent}     `));
  }
  // The full line the alias form stands for, read with the table of the policy the owner signs (never cut: what runs is what is signed).
  if (p.expanded !== undefined) lines.push(...wrapText(`expands to: ${printable(p.expanded, 2048)}`, WIDTH, `${indent}     `));
  if (p.flag !== undefined) lines.push(`${indent}     ! asked by the caller, not decided by you: ${p.flag}`);
  if (p.why !== undefined) lines.push(...wrapText(`why: ${printable(p.why, 200)}`, WIDTH, `${indent}     `));
  if (p.note !== undefined) lines.push(...wrapText(`note: ${printable(p.note, 300)}`, WIDTH, `${indent}     `));
  return lines;
}

/**
 * The definitions a set PROPOSES that an entry uses (#388), each in FULL on one line (never cut or wrapped: it is what gets signed with the entries), with the
 * entries that use it. Nothing is shown for a definition that no entry uses: it would never be added.
 */
export function proposalLines(view: AdminSetView, plan: readonly SetEntryPlan[], indent: string): string[] {
  const used = (view.aliases ?? []).flatMap((a) => {
    const by = plan.filter((p) => p.proposed?.includes(a.name) === true).map((p) => p.index);
    return by.length === 0 ? [] : [{ a, by }];
  });
  if (used.length === 0) return [];
  return [
    `${indent}command aliases this set PROPOSES (not defined on the target; signing an entry that uses one also signs its definition, read it in full):`,
    ...used.map(({ a, by }) => `${indent}  <@${a.name}> = ${JSON.stringify(printable(a.text, 512))}  (used by ${by.length === 1 ? 'entry' : 'entries'} ${by.join(', ')})`),
  ];
}

/** The header of a set: id (8 characters), name, tool, caller, digest (12), times, the caller's reason. */
export function setHeaderLines(view: AdminSetView, now: number, indent: string): string[] {
  const out = [`${indent}set ${short(view.id)}  "${printable(view.name, 60)}"${view.tool === undefined ? '' : ` (${printable(view.tool, 60)})`}  from ${printable(view.peerName, 100)}  digest ${shortDigest(view.digest)}`];
  out.push(`${indent}  asked ${relativeText(view.createdAt, now)}, expires ${relativeText(view.expiresAt, now)}, ${view.entries.length} ${view.entries.length === 1 ? 'entry' : 'entries'}`);
  if (view.why !== undefined) out.push(...wrapText(`why: ${printable(view.why, 200)}`, WIDTH, `${indent}  `));
  return out;
}

export interface SetBlockInput {
  /** The name of the target machine, as the owner types it. */
  machine: string;
  view: AdminSetView;
  plan: SetEntryPlan[];
  /** Epoch seconds on THIS machine (the times of the set were shifted onto it). */
  now: number;
}

/** The block of ONE set in `machine requests <machine>`: header, entries, the exact commands to decide it. */
export function setBlockLines(i: SetBlockInput): string[] {
  const { view, machine } = i;
  const out = [...setHeaderLines(view, i.now, '  '), ...proposalLines(view, i.plan, '    ')];
  for (const p of i.plan) out.push(...entryLines(p, '    '));
  const id = short(view.id);
  out.push(`    sign:   machine admin allow-set ${machine} ${id} --entries <numbers or ids> | --all-entries`);
  out.push(`            lifetime: --for <duration> | --times <n> | --until <date>, else the hint of the entry`);
  out.push(`    refuse: machine admin allow-set ${machine} ${id} --deny [--reason <text>]`);
  out.push(`            no signature and no passphrase: it only refuses`);
  out.push(...wrapText('a set grants nothing: only the policy you sign (you read it first, then y/N and the passphrase) adds an entry', WIDTH, '    '));
  return out;
}
