import type { AllowedEntryData } from '../components/AllowedList.js';
import type { EditAction, EditPrepared } from './allowedEdit.js';

// What the confirmation of a delete or of a change of lifetime says about the entries it touches (pure: the dialog only shows it).

const where = (r: AllowedEntryData): string => (r.peerName === '' ? '' : ` (own list of ${r.peerName})`);

/** The lifetime of an entry before and after the change, from the prepared policy; undefined when the policy does not list it. */
export function lifetimeOf(prepared: EditPrepared | undefined, r: AllowedEntryData): { before: string; after: string; widens: boolean } | undefined {
  const e = prepared?.entries.find((x) => x.ref.index === r.index && x.ref.peerUuid === r.peerUuid);
  return e === undefined ? undefined : { before: e.lifetimeBefore, after: e.lifetimeAfter ?? '', widens: e.widens === true };
}

/** One line per command, "sh ipconfig": the machine is in the title of the dialog. A change of lifetime adds "before -> after" (and "widens"). */
export function commandLines(rows: AllowedEntryData[], action: EditAction['kind'], prepared: EditPrepared | undefined): string[] {
  return rows.map((r) => {
    const life = action === 'lifetime' ? lifetimeOf(prepared, r) : undefined;
    return `${r.shell} ${r.text}${where(r)}${r.actorLine === undefined ? '' : ` (${r.actorLine})`}${life === undefined ? '' : `: ${life.before} -> ${life.after}${life.widens ? ' (widens)' : ''}`}`;
  });
}

/** What a deletion empties, as ONE warning (the default list, the own list of a peer): undefined when it empties nothing. This one matters to the decision, so it is not a grey note. */
export function emptiedWarning(prepared: EditPrepared | undefined, rows: AllowedEntryData[], machineName: string): string | undefined {
  if (prepared === undefined) {
    return undefined;
  }
  const parts: string[] = [];
  if (prepared.emptiedDefaults) {
    parts.push(`The default list will be EMPTY: every trusted peer without a list of its own is refused every command on ${machineName}.`);
  }
  if (prepared.emptiedPeerLists.length > 0) {
    const named = prepared.emptiedPeerLists.map((uuid) => rows.find((r) => r.peerUuid === uuid)?.peerName ?? uuid).join(', ');
    parts.push(`The own list of ${named} will be EMPTY: it may then run nothing on ${machineName}.`);
  }
  return parts.length === 0 ? undefined : parts.join(' ');
}

/** The two facts that do not change the decision, for the folded Details: the policy version and where the signed policy goes. Nothing while the next policy is not prepared. */
export function editDetails(prepared: EditPrepared | undefined, machine: { name: string; isSelf: boolean }): string[] {
  if (prepared === undefined) {
    return [];
  }
  return [
    `Policy version ${prepared.fromVersion} -> ${prepared.toVersion}.`,
    machine.isSelf ? `Signed here, then installed on ${machine.name} (this machine).` : `Signed here, then sent to ${machine.name} directly, or stored in its relay inbox when it is not reachable.`,
  ];
}

/** The ONE consequence line under the commands: what stops (a deletion) or what is replaced (a lifetime). */
export function editConsequence(count: number, action: EditAction['kind'], words: string | null): string {
  const one = count === 1;
  return action === 'delete'
    ? `Peers that run ${one ? 'it' : 'them'} are refused, or held for your answer.`
    : `${one ? 'It is' : 'They are'} replaced with the new lifetime${words === null ? '' : ` (${words})`}; the counters start again.`;
}
