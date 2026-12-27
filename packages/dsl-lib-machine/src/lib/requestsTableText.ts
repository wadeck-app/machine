import type { BatchAllowItem, BatchSetOutcome } from '../components/BatchAllowDialog.js';
import { NO_REASON_TEXT } from '../components/DenyForm.js';
import { entriesLeft } from './allowSetFlow.js';
import type { ExpansionFacts } from './requestExpansion.js';
import { machineOfRow, refOfRow, REFUSED_ID, type Capability, type TableRow } from './requestsTableRows.js';

// The sentences and the small derivations of the Requests table that need no screen: the line after a Deny, the line after the batch Allow of sets, the empty text, the batch items and the facts of an open row.

/** The line that says what a Deny did: who was told, with which reason, and how many refused rows were only hidden. */
export function deniedText(list: TableRow[], reason: string | undefined): string {
  const waiting = list.flatMap((r) => (r.src.kind === 'held' ? [r.src.row] : []));
  const setRowsDenied = list.filter((r) => r.src.kind === 'set');
  const deniedSets = setRowsDenied.length;
  const hiddenRows = list.filter((r) => r.src.kind === 'refused');
  const first = waiting[0];
  const what =
    waiting.length === 1 && deniedSets === 0 && first !== undefined
      ? `Denied ${first.command}${first.machine !== undefined ? ` on ${first.machine.name} (${first.machine.name} was told)` : ` from ${first.peerText}`}`
      : waiting.length === 0 && deniedSets === 1
        ? `Denied the set "${setRowsDenied[0]?.command ?? ''}"`
        : `Denied ${waiting.length + deniedSets} requests`;
  const hidden = hiddenRows.length > 0 ? `. ${hiddenRows.length} refused ${hiddenRows.length === 1 ? 'request is' : 'requests are'} hidden from the list` : '';
  return `${what}: nothing was signed. The caller${waiting.length + deniedSets === 1 ? ' was' : 's were'} told: ${reason ?? NO_REASON_TEXT}${hidden}`;
}

/** The title of the Deny card: how many requests are denied and how many refused rows are only hidden. */
export function denyCardTitle(list: TableRow[]): string {
  const refused = list.filter((r) => r.src.kind === 'refused').length;
  const asked = list.length - refused;
  return `Deny ${asked} ${asked === 1 ? 'request' : 'requests'}${refused > 0 ? ` and hide ${refused} refused` : ''}`;
}

/** The result of a batch Allow of sets: one sentence per set, and whether it is a warning (a set failed, or a mark failed after the policy was signed). */
export function setsDoneResult(outcomes: BatchSetOutcome[]): { tone: 'success' | 'warning'; text: string } {
  const lines = outcomes.map((o) => (o.status === 'posted' ? `Allowed ${o.picked} ${o.picked === 1 ? 'entry' : 'entries'} of the set "${o.item.set.name}"${o.mark.status === 'marked' ? `; entries ${o.mark.declined.join(', ')} marked declined` : ''}.` : `The set "${o.item.set.name}" was not allowed: ${o.message}`));
  const warnings = outcomes.flatMap((o) => (o.status === 'posted' && o.mark.status === 'failed' ? [o.mark.message] : []));
  const failed = outcomes.some((o) => o.status === 'failed');
  return { tone: failed || warnings.length > 0 ? 'warning' : 'success', text: [...lines, ...warnings].join(' ') };
}

/** What the empty table says: everything hidden, nothing waiting (the refused are behind a filter), or no match. */
export function emptyTableText(input: { rows: number; hiddenCount: number; stateFilter: string; query: string; shown: number; emptyMessage: string }): string {
  const { rows, hiddenCount, stateFilter, query, shown, emptyMessage } = input;
  if (rows === 0 && hiddenCount > 0) {
    return `Every refused request is hidden (${hiddenCount}): Show hidden brings them back`;
  }
  if (rows === 0) {
    return emptyMessage;
  }
  if (stateFilter === 'waiting' && query === '' && shown === 0) {
    return `Nothing is waiting. ${rows} refused ${rows === 1 ? 'is' : 'are'} behind the Refused filter.`;
  }
  return 'No request matches the filters';
}

/** The rows of a batch Allow: the held requests and the refused ones (those under a synthetic id); a set is a separate list. */
export function batchItemsOf(list: TableRow[], allow: Capability | undefined): BatchAllowItem[] {
  return list.flatMap((r): BatchAllowItem[] => {
    if (r.src.kind === 'held') {
      return [{ row: r.src.row, machine: machineOfRow(r.src.row, allow), machineRef: refOfRow(r.src.row) }];
    }
    if (r.src.kind === 'refused') {
      const p = r.src.row;
      return [{ row: { id: `${REFUSED_ID}${r.key}`, shell: p.shell, command: p.command, countText: p.countText, peer: p.peer, ...(p.renewal !== undefined ? { renewal: p.renewal } : {}), ...(p.inputDecl !== undefined ? { inputDecl: p.inputDecl } : {}) }, machine: r.src.group.allow.machine, machineRef: r.src.group.machine.uuid }];
    }
    return [];
  });
}

/** The facts the open row of a request or of a set says (task #320): one KeyValueList of the standard table expansion, for every row. */
export function factsOf(r: TableRow, reachability: Record<string, { state: string; text: string }> | undefined): ExpansionFacts {
  const src = r.src;
  const base = { askedAtMs: r.askedAtMs, askedFallback: r.askedFallback, timesText: r.timesText };
  if (src.kind === 'set') {
    const s = src.item.set;
    return { ...base, kind: 'set', ...(src.item.canAllow ? { signFor: s.machine.name } : {}), set: { count: entriesLeft(s.entries).length, total: s.entries.length, ...(s.tool !== undefined ? { tool: s.tool } : {}), ...(s.why !== undefined ? { why: s.why } : {}), digest: s.digest, stdinCount: entriesLeft(s.entries).filter((e) => e.stdin !== undefined).length } };
  }
  const p = src.row;
  const machine = src.kind === 'held' ? src.target : r.canAllow ? src.group.allow.machine : undefined;
  const machineUuid = src.kind === 'held' ? src.row.machine?.uuid : src.group.machine.uuid;
  const reach = machineUuid !== undefined ? reachability?.[machineUuid] : undefined;
  return {
    ...base,
    kind: 'single',
    shell: p.shell,
    command: p.command,
    ...(reach !== undefined ? { reachability: reach.text } : {}),
    ...(p.inputDecl !== undefined ? { inputDecl: p.inputDecl } : {}),
    ...(p.renewal !== undefined ? { renewal: { note: p.renewal.note, entry: p.renewal.entry, ...(p.renewalExpanded !== undefined ? { expanded: p.renewalExpanded } : {}) } } : {}),
    ...(src.kind === 'held' && src.row.ask !== undefined ? { ask: src.row.ask } : {}),
    ...(p.note !== undefined ? { note: p.note } : {}),
    ...(p.commandTruncated === true ? { commandTruncated: true } : {}),
    ...(machine !== undefined && !(src.kind === 'held' && src.answered) ? { signFor: machine.name } : {}),
  };
}
