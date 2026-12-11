import type { AllowedEntryData } from '../components/AllowedList.js';
import type { EditAction, EditPrepared } from './allowedEdit.js';

// What the confirmation of a delete or of a change of lifetime says about the entries it touches (pure: the dialog only shows it).

const where = (r: AllowedEntryData): string => (r.peerName === '' ? '' : ` (own list of ${r.peerName})`);

/** The lifetime of an entry before and after the change, from the prepared policy; undefined when the policy does not list it. */
export function lifetimeOf(prepared: EditPrepared | undefined, r: AllowedEntryData): { before: string; after: string; widens: boolean } | undefined {
  const e = prepared?.entries.find((x) => x.ref.index === r.index && x.ref.peerUuid === r.peerUuid);
  return e === undefined ? undefined : { before: e.lifetimeBefore, after: e.lifetimeAfter ?? '', widens: e.widens === true };
}

/** One read-only field per command: a single command is "Command", several are "Command 1", "Command 2" ... */
export function commandFields(rows: AllowedEntryData[], action: EditAction['kind'], prepared: EditPrepared | undefined): Array<{ label: string; value: string }> {
  if (rows.length === 1) {
    return [{ label: 'Command', value: (rows[0] as AllowedEntryData).text + where(rows[0] as AllowedEntryData) }];
  }
  return rows.map((r, i) => {
    const life = action === 'lifetime' ? lifetimeOf(prepared, r) : undefined;
    return { label: `Command ${i + 1}`, value: `${r.shell} ${r.text}${where(r)}${life === undefined ? '' : `: ${life.before} -> ${life.after}${life.widens ? ' (widens)' : ''}`}` };
  });
}

/** The sentences under the commands: the policy version, what a deletion empties, and where the signed policy goes. Nothing while the next policy is not prepared. */
export function editNotes(prepared: EditPrepared | undefined, rows: AllowedEntryData[], action: EditAction['kind'], machine: { name: string; isSelf: boolean }): string[] {
  if (prepared === undefined) {
    return [];
  }
  const name = machine.name;
  const notes: string[] = [];
  notes.push(`Policy version ${prepared.fromVersion} -> ${prepared.toVersion}. Every trusted peer without a list of its own may then run ${prepared.defaultCount} command${prepared.defaultCount === 1 ? '' : 's'} on ${name}.`);
  if (prepared.emptiedPeerLists.length > 0) {
    const named = prepared.emptiedPeerLists.map((uuid) => rows.find((r) => r.peerUuid === uuid)?.peerName ?? uuid).join(', ');
    notes.push(`The own list of ${named} will be EMPTY: a peer with a list of its own uses only that list, so it may then run nothing on ${name}.`);
  }
  if (prepared.emptiedDefaults) {
    notes.push(`The default list will be EMPTY: every trusted peer without a list of its own is refused every command on ${name}.`);
  }
  if (action === 'lifetime') {
    notes.push('Each changed entry is replaced by itself with the new lifetime: its counter starts again. A duration counts from the moment you sign.');
  }
  notes.push(machine.isSelf ? `Signed here, then installed on ${name} (this machine).` : `Signed here, then sent to ${name} directly, or stored in its relay inbox when it is not reachable.`);
  return notes;
}

/** The warning above the passphrase: what stops being allowed, or how long the commands are allowed from now. */
export function editWarning(count: number, action: EditAction['kind'], machineName: string, words: string | null): string {
  const one = count === 1;
  return action === 'delete'
    ? `${one ? 'This command stops' : 'These commands stop'} being allowed on ${machineName}: peers that run ${one ? 'it' : 'them'} are refused (or held for your answer) from then on. A deletion only restricts, and only the admin passphrase can sign it.`
    : `This changes how long ${one ? 'this command is' : 'these commands are'} allowed on ${machineName} for every peer that may run ${one ? 'it' : 'them'}${words === null ? '' : `: ${words}`}. Only the admin passphrase can sign it.`;
}
