import { describeInput, printable, shortDigest, type AdminSetView, type AliasPlan, type SetEntryPlan, type SetEntryStatus } from '@wadeck-app/machine-core';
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
    if (first.length <= WIDTH) {
      lines.push(first);
    } else {
      lines.push(...wrapText(`${p.index}. ${p.shell}${tail}`, WIDTH, `${indent}  `));
    }
    lines.push(...wrapText(text, WIDTH, `${indent}     `));
  }
  // The full line the alias form stands for, read with the table of the policy the owner signs (never cut: what runs is what is signed).
  if (p.expanded !== undefined) {
    lines.push(...wrapText(`expands to: ${printable(p.expanded, 2048)}`, WIDTH, `${indent}     `));
  }
  if (p.flag !== undefined) {
    lines.push(`${indent}     ! asked by the caller, not decided by you: ${p.flag}`);
  }
  if (p.why !== undefined) {
    lines.push(...wrapText(`why: ${printable(p.why, 200)}`, WIDTH, `${indent}     `));
  }
  if (p.note !== undefined) {
    lines.push(...wrapText(`note: ${printable(p.note, 300)}`, WIDTH, `${indent}     `));
  }
  return lines;
}

/**
 * The definitions a set PROPOSES (#388, D-alias-as-entry-row), each in FULL on one line (never cut or wrapped: it is what gets signed), with the entries that use it. With `rows`
 * (the policy-aware list of `planSetAliases`) an alias no entry uses is listed too and a definition the policy holds otherwise says it cannot be allowed: an alias is signed
 * alone with `--aliases <names>`, or with the entries that use it. Without `rows`: only the definitions an entry of the plan uses.
 */
export function proposalLines(view: AdminSetView, plan: readonly SetEntryPlan[], indent: string, rows?: readonly AliasPlan[]): string[] {
  const done = new Set(plan.filter((p) => p.status === 'already-allowed').map((p) => p.index));
  const used = (rows ?? (view.aliases ?? []).map((a): AliasPlan => ({ ...a, usedBy: plan.filter((p) => p.proposed?.includes(a.name) === true).map((p) => p.index), status: 'new', pickable: true }))).filter((r) => rows !== undefined || r.usedBy.length > 0);
  if (used.length === 0) {
    return [];
  }
  const list = (n: readonly number[]): string => `${n.length === 1 ? 'entry' : 'entries'} ${n.join(', ')}`;
  // The entries already allowed are not listed below: a definition they use says so, with their original numbers.
  const usedBy = (all: readonly number[]): string => {
    const by = all.filter((i) => !done.has(i));
    const left = all.filter((i) => done.has(i));
    if (all.length === 0) {
      return 'no entry; tick it alone with --aliases';
    }
    return left.length === 0 ? list(by) : by.length === 0 ? `${list(left)} (already allowed)` : `${list(by)} (${left.join(', ')} already allowed)`;
  };
  return [
    `${indent}command aliases this set PROPOSES (not defined on the target; signing an entry that uses one also signs its definition, an alias can also be signed alone with --aliases <names>; read each in full):`,
    ...used.flatMap((r) => [`${indent}  <@${r.name}> = ${JSON.stringify(printable(r.text, 512))}  (used by ${usedBy(r.usedBy)})${r.pickable ? '' : '  [cannot be allowed]'}`, ...(r.note === undefined ? [] : wrapText(`note: ${printable(r.note, 300)}`, WIDTH, `${indent}      `))]),
  ];
}

/** True when every entry of the set is already allowed and no definition is left to sign: nothing to decide, it is not listed (the Requests page leaves such a set out too). */
export const nothingLeft = (plan: readonly SetEntryPlan[], rows: readonly AliasPlan[] = []): boolean => plan.every((p) => p.status === 'already-allowed') && !rows.some((r) => r.pickable);

/** The header of a set: id (8 characters), name, tool, caller, digest (12), times, the caller's reason. */
export function setHeaderLines(view: AdminSetView, now: number, indent: string): string[] {
  const out = [`${indent}set ${short(view.id)}  "${printable(view.name, 60)}"${view.tool === undefined ? '' : ` (${printable(view.tool, 60)})`}  from ${printable(view.peerName, 100)}  digest ${shortDigest(view.digest)}`];
  out.push(`${indent}  asked ${relativeText(view.createdAt, now)}, expires ${relativeText(view.expiresAt, now)}, ${view.entries.length} ${view.entries.length === 1 ? 'entry' : 'entries'}`);
  if (view.why !== undefined) {
    out.push(...wrapText(`why: ${printable(view.why, 200)}`, WIDTH, `${indent}  `));
  }
  return out;
}

export interface SetBlockInput {
  /** The name of the target machine, as the owner types it. */
  machine: string;
  view: AdminSetView;
  plan: SetEntryPlan[];
  /** The definitions the set proposes that are still a decision (`planSetAliases`): rows of the same block, tickable alone with --aliases. */
  aliasRows?: readonly AliasPlan[];
  /** Epoch seconds on THIS machine (the times of the set were shifted onto it). */
  now: number;
  /** The policy mode of the target; `local`: no admin command is printed (MACH-161). Default `admin`. */
  policyMode?: 'admin' | 'local';
}

/** The block of ONE set in `machine requests <machine>`: header, entries, the exact commands to decide it. */
export function setBlockLines(i: SetBlockInput): string[] {
  const { view, machine } = i;
  const out = [...setHeaderLines(view, i.now, '  '), ...proposalLines(view, i.plan, '    ', i.aliasRows)];
  const left = i.plan.filter((p) => p.status !== 'already-allowed');
  // What is already allowed is not a request: one line, the numbers of the others stay the original ones.
  if (left.length < i.plan.length) {
    out.push(`    ${i.plan.length - left.length} of ${i.plan.length} entries already allowed, not listed`);
  }
  for (const p of left) out.push(...entryLines(p, '    '));
  // MACH-161: no admin command for a machine that manages its own list (`machine admin allow-set` is refused there): say what can be done instead.
  const id = short(view.id);
  // MACH-168: decided ON that machine with its local key. The page text is the shared notice; the screen prints the commands with the real id.
  if (i.policyMode === 'local') {
    out.push(...wrapText(`${machine} manages its own allow list (policy mode local): an admin signature would be refused, so this set is decided on ${machine} itself (run these there):`, WIDTH, '    '));
    out.push(`    approve: machine policy allow-set ${id} --entries <numbers or ids> | --all-entries`);
    if (i.aliasRows?.some((r) => r.pickable) === true) {
      out.push(`             --aliases <names>: also (or only) sign the proposed aliases above`);
    }
    out.push(`             lifetime: --for <duration> | --times <n> | --until <date>, else the hint of the entry`);
    out.push(`             one review, the local passphrase, one policy signed with the local key`);
    out.push(`    refuse:  machine policy deny-set ${id} [--reason <text>]`);
    out.push(`             no signature and no passphrase: it only refuses`);
    out.push(...wrapText('the page cannot do it yet (browser signing with the local key is not built); `machine policy delegate` gives the whole list back to the admin', WIDTH, '    '));
    return out;
  }
  out.push(`    sign:   machine admin allow-set ${machine} ${id} --entries <numbers or ids> | --all-entries`);
  if (i.aliasRows?.some((r) => r.pickable) === true) {
    out.push(`            --aliases <names>: also (or only) sign the proposed aliases above`);
  }
  out.push(`            lifetime: --for <duration> | --times <n> | --until <date>, else the hint of the entry`);
  out.push(`    refuse: machine admin allow-set ${machine} ${id} --deny [--reason <text>]`);
  out.push(`            no signature and no passphrase: it only refuses`);
  out.push(...wrapText('a set grants nothing: only the policy you sign (you read it first, then y/N and the passphrase) adds an entry', WIDTH, '    '));
  return out;
}
