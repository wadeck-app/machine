// The Aliases cell of the Machines table shows ONE alias and how many more there are: a machine with several long aliases would otherwise push the actions of its row out
// of view (UX review 6, 1). The text is the one the daemon list gives ("tc", or "tc (local), work (network)" when an alias comes from the admin-signed list): aliases are
// separated by ", " and an alias never holds one (a label has no comma or space), so the origin in parentheses stays with its alias. Nothing is dropped: the whole text is the
// tooltip of the cell and a line of the row details.

const SEPARATOR = ', ';

/** `first`: the alias shown ('' when there is none); `more`: how many others the cell only counts. */
export function aliasesSummary(text: string): { first: string; more: number } {
  if (text === '') {
    return { first: '', more: 0 };
  }
  const aliases = text.split(SEPARATOR);
  return { first: aliases[0] ?? '', more: aliases.length - 1 };
}
