// The Aliases cell of the Machines table shows ONE alias and how many more there are: a machine with several long aliases would otherwise push the actions of its row out
// of view (UX review 6, 1). The text is the one the daemon list gives: every alias is a network alias and is plain ("box, work"); a local alias that exists on this machine only
// carries a mark ("tc (this machine only), work", UX review 7). Aliases are separated by ", " and an alias never holds one (a label has no comma or space), so the mark stays
// with its alias. Nothing is dropped: the whole text is the tooltip of the cell and a line of the row details.

const SEPARATOR = ', ';

/** The mark of a local alias that exists on this machine only (the same text as the module backend, app-module-machine commons/aliasCell.ts). */
export const THIS_MACHINE_ONLY = '(this machine only)';

/** The tooltip of that mark. */
export const THIS_MACHINE_ONLY_TOOLTIP = 'Not shared with the network: only this machine knows it.';

const MARK = ` ${THIS_MACHINE_ONLY}`;

/** `first`: the alias shown, without its mark ('' when there is none); `more`: how many others the cell only counts; `firstThisMachineOnly`: the first one carries the mark. */
export function aliasesSummary(text: string): { first: string; more: number; firstThisMachineOnly: boolean } {
  if (text === '') {
    return { first: '', more: 0, firstThisMachineOnly: false };
  }
  const aliases = text.split(SEPARATOR);
  const head = aliases[0] ?? '';
  const marked = head.endsWith(MARK);
  return { first: marked ? head.slice(0, -MARK.length) : head, more: aliases.length - 1, firstThisMachineOnly: marked };
}
