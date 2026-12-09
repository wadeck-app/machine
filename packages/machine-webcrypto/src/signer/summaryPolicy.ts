import type { PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { describeInput } from '../inputDeclaration.js';
import { describeLimits } from '../lifetime.js';
import { describePlaceholder, splitTypedText } from '../placeholderText.js';
import { DEFAULT_MAX_ITEMS, SummaryBuilder, esc, iso, plural, type Summary, type SummaryOptions, type SummarySegment } from './summaryTypes.js';
import { POLICY_DOMAIN } from '../documents.js';

// policy/v1: the whole resulting allow list, entry by entry. The signer has no trusted previous version, so it never claims a difference: every allowed
// command is shown as granted (spec 4.2 and review M8: the full list, no diff against a page-supplied base).

type DenyEntry = NonNullable<PolicyBody['deny']>[number];

const commandsOf = (n: number): string => plural(n, 'command');

function lifetimeText(entry: PolicyEntry, now: number): string {
  const limits = entry.limits;
  if (limits === undefined) return 'permanent';
  const base = Object.keys(limits).length === 0 ? 'permanent (empty limits)' : describeLimits(limits, now);
  return limits.renewals === undefined ? base : `${base}, renewed ${plural(limits.renewals, 'time')}`;
}

function textSegments(text: string): SummarySegment[] {
  return splitTypedText(text).map(seg => {
    if (seg.kind === 'text') return { kind: 'text', text: seg.text };
    const d = describePlaceholder(seg.spec, 'windows');
    return { kind: 'placeholder', text: seg.text, label: seg.label, accepts: d.accepts, example: d.example };
  });
}

function addEntry(out: SummaryBuilder, entry: PolicyEntry | DenyEntry, tail: string, widens: boolean): void {
  const typed = entry.template !== undefined;
  const text = (typed ? entry.template : entry.command) as string;
  const segments = typed ? textSegments(text) : undefined;
  out.add('entry', 1, `${entry.shell} ${typed ? 'typed' : 'exact'} ${esc(text)} | ${tail}`, widens, segments);
  for (const seg of segments ?? []) {
    if (seg.kind === 'placeholder') out.add('detail', 2, `placeholder ${seg.text}: ${seg.accepts} (example: ${seg.example})`);
  }
}

/** The allow entries of one list, within the budget; says what it leaves out. Returns the number shown. */
function addAllowList(out: SummaryBuilder, list: readonly PolicyEntry[], max: number, now: number, where: string): void {
  out.widenCount += list.length;
  const shown = Math.min(list.length, max);
  for (const entry of list.slice(0, shown)) {
    const input = entry.input === undefined ? '' : ` | ${describeInput(entry.input)}`;
    addEntry(out, entry, `${lifetimeText(entry, now)}${input}`, true);
  }
  const hidden = list.length - shown;
  if (hidden > 0) {
    out.omitted += hidden;
    out.omittedWidening += hidden;
    out.notShown.push(`${hidden} more allowed ${hidden === 1 ? 'command' : 'commands'} in ${where}`);
    out.add('omitted', 1, `+${hidden} more ${hidden === 1 ? 'command' : 'commands'} not shown (${hidden === 1 ? '1 of them is granted' : `${hidden} of them are granted`}): show the full list before signing`, true);
  }
}

export function summarizePolicy(body: PolicyBody, options: SummaryOptions): Summary {
  const max = options.maxItemsPerSection ?? DEFAULT_MAX_ITEMS;
  const out = new SummaryBuilder();
  out.add('title', 0, `Policy for machine ${body.target}: list version ${body.version}, ${body.baseVersion === 0 ? 'the first version' : `edited from version ${body.baseVersion}`}`);
  out.add('field', 0, `Signed by admin key ${body.adminKeyId}`);
  out.add('field', 0, `Issued ${iso(body.issuedAt)}; can be applied from ${iso(body.notBefore)} until ${iso(body.notAfter)}`);
  out.add('field', 0, `Policy format version ${body.v}`);
  const peerIds = Object.keys(body.peers).sort();
  const total = body.defaults.length + peerIds.reduce((n, id) => n + (body.peers[id] as PolicyEntry[]).length, 0);
  if (total > 0) out.add('note', 0, 'No previous version is known to the signer: every allowed command below is shown as granted');

  out.add('section', 0, `Allowed for every peer without its own list (${commandsOf(body.defaults.length)})`);
  if (body.defaults.length === 0) out.add('note', 1, '(empty: no command is allowed to a peer without its own list)');
  addAllowList(out, body.defaults, max, options.now, 'the list for every peer');

  const shownPeers = peerIds.slice(0, max);
  for (const id of shownPeers) {
    const list = body.peers[id] as PolicyEntry[];
    out.add('section', 0, `Own list for peer ${id} (${commandsOf(list.length)}): this peer gets ONLY this list`);
    if (list.length === 0) out.add('note', 1, '(empty: this peer is allowed no command)');
    addAllowList(out, list, max, options.now, `the list for peer ${id}`);
  }
  const hiddenPeers = peerIds.slice(shownPeers.length);
  if (hiddenPeers.length > 0) {
    const commands = hiddenPeers.reduce((n, id) => n + (body.peers[id] as PolicyEntry[]).length, 0);
    out.widenCount += commands;
    out.omitted += commands;
    out.omittedWidening += commands;
    out.notShown.push(`${plural(hiddenPeers.length, 'peer list')} (${commandsOf(commands)})`);
    out.add('omitted', 0, `+${hiddenPeers.length} more peer ${hiddenPeers.length === 1 ? 'list' : 'lists'} not shown (${commandsOf(commands)} in them${commands > 0 ? ', all granted' : ''}): show the full list before signing`, commands > 0);
  }

  if (body.deny !== undefined) {
    const shown = Math.min(body.deny.length, max);
    out.add('section', 0, `Blocked on this machine (${commandsOf(body.deny.length)}), refused before any allow list is read`);
    for (const entry of body.deny.slice(0, shown)) addEntry(out, entry, entry.reason === undefined ? 'no reason given' : `reason ${esc(entry.reason)}`, false);
    const hidden = body.deny.length - shown;
    if (hidden > 0) {
      out.omitted += hidden;
      out.notShown.push(`${hidden} more blocked ${hidden === 1 ? 'command' : 'commands'}`);
      out.add('omitted', 1, `+${hidden} more blocked ${hidden === 1 ? 'command' : 'commands'} not shown (blocks only restrict): show the full list before signing`);
    }
  }
  return out.build(POLICY_DOMAIN, out.widenCount > 0);
}
