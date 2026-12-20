import type { InputDeclaration } from '@wadeck-app/machine-core';
import { askRisk, askSummary, type CallerAsk } from './callerAsk.js';
import { readOnlyVerdict } from './quickAllow.js';
import { askedCell } from './requestsTable.js';
import { stdinNotice } from './stdinNotice.js';

// The lines of the open row of the Requests table (variant B): the facts the row leaves out, as label and value for the KeyValueList of dsl-ui. Short on purpose: a value is
// 15 words at most (the reason a caller wrote is that caller's own text). No React, no I/O.

export interface ExpansionItem {
  label: string;
  value: string;
  mono?: boolean;
  breakAll?: boolean;
  /** A rarely useful fact: shown behind the "More details" fold, not in the open row. */
  fold?: boolean;
}

export interface ExpansionFacts {
  kind: 'single' | 'set';
  shell?: string;
  /** The command, for the read-only rule. */
  command?: string;
  askedAtMs: number | undefined;
  askedFallback: string;
  /** "3 times", "1 time"; anything else (a notice: "reported") adds no line. */
  timesText: string;
  /** The full reachability text of the machine that holds the request, when known. */
  reachability?: string;
  inputDecl?: InputDeclaration;
  renewal?: { note: string; entry?: string; expanded?: string };
  ask?: CallerAsk;
  /** A notice another machine reported: what it says, and whether the command is cut. */
  note?: string;
  commandTruncated?: boolean;
  /** The machine an Allow signs for; absent when Allow is not offered for the row (no consent line). */
  signFor?: string;
  set?: { count: number; total?: number; tool?: string; why?: string; digest: string; stdinCount: number };
}

const TIMES = /^(\d+) times?$/;

export function expansionItems(f: ExpansionFacts, nowMs: number): ExpansionItem[] {
  const out: ExpansionItem[] = [];
  const asked: ExpansionItem = { label: 'Asked at', value: askedCell({ askedAtMs: f.askedAtMs, askedFallback: f.askedFallback }, nowMs).title };
  if (f.kind === 'set' && f.set !== undefined) {
    const s = f.set;
    // The reason and what Allow means stay visible; the count, the time, the stdin count and the digest (each entry shows its own stdin badge) are behind one fold.
    if (s.why !== undefined) {
      out.push({ label: 'Reason given', value: s.why });
    }
    if (f.signFor !== undefined) {
      out.push({ label: 'Allow means', value: `Widens rights: every trusted peer may run each ticked entry on ${f.signFor}, byte for byte.` });
    }
    out.push({ label: 'Commands', value: `${s.total !== undefined && s.total !== s.count ? `${s.count} of ${s.total} left` : s.count}${s.tool !== undefined ? `, from ${s.tool}` : ''}`, fold: true }, { ...asked, fold: true });
    if (s.stdinCount > 0) {
      out.push({ label: 'Stdin', value: `${s.stdinCount} of ${s.count} accept stdin`, fold: true });
    }
    out.push({ label: 'Digest', value: s.digest, mono: true, breakAll: true, fold: true });
    return out;
  }
  if (f.shell !== undefined) {
    out.push({ label: 'Shell', value: f.shell, mono: true });
  }
  out.push(asked);
  const times = TIMES.exec(f.timesText);
  if (times !== null) {
    out.push({ label: 'Times asked', value: f.timesText });
  }
  if (f.reachability !== undefined) {
    out.push({ label: 'Reachability', value: f.reachability });
  }
  const readOnly = readOnlyVerdict({ ...(f.shell !== undefined ? { shell: f.shell } : {}), ...(f.command !== undefined ? { command: f.command } : {}) });
  // The rule that matched, its first sentence only (the second one says how the text was checked).
  if (readOnly.readOnly) {
    out.push({ label: 'Read-only', value: `${(readOnly.why.split('. ')[0] as string).replace(/\s*\([^)]*\)/g, '').replace(/\.$/, '')}.` });
  }
  if (f.inputDecl !== undefined) {
    out.push({ label: 'Stdin', value: stdinNotice(f.inputDecl).detail });
  }
  if (f.renewal !== undefined) {
    out.push({ label: 'Renewal', value: `${f.renewal.note}; Allow replaces that entry.` });
    // The entry as it is written (untrusted text, a text node), with what it stands for when it follows an alias.
    if (f.renewal.entry !== undefined) {
      out.push({ label: 'Replaces entry', value: f.renewal.expanded !== undefined ? `${f.renewal.entry} = ${f.renewal.expanded}` : f.renewal.entry, mono: true });
    }
  }
  if (f.ask !== undefined && askSummary(f.ask) !== '') {
    const risk = askRisk(f.ask);
    out.push({ label: 'Caller asks', value: `${askSummary(f.ask)}${risk !== undefined ? ` (${risk})` : ''}` });
  }
  const report = [f.note, f.commandTruncated === true ? 'Command cut.' : undefined].filter((p): p is string => p !== undefined);
  if (report.length > 0) {
    out.push({ label: 'Report', value: report.join(' ') });
  }
  if (f.signFor !== undefined) {
    out.push({
      label: 'Allow means',
      value: f.renewal !== undefined ? `Renews the entry on ${f.signFor}: it is replaced, its counter starts again.` : `Widens rights: every trusted peer may run this on ${f.signFor}, byte for byte.`,
    });
  }
  return out;
}
