// The text of the Aliases cell of the Machines table (UX review 7): every alias a machine answers to. Every alias is a network alias and is plain; the exception is a local
// alias that exists on this machine only, which says so ("tc (this machine only)"). BROWSER-SAFE (the scenario mock and the real route share it, so the two cannot drift). The
// mark is the one of dsl-lib-machine `aliasesSummary` (THIS_MACHINE_ONLY), which cuts it back off to draw the cell.
//
// `aliases` is what the daemon list gives (local and network merged, the local one winning on this machine); `network` is the part that comes from the admin-signed list
// (`networkAliases` of the list, not shadowed). `network` absent (an older daemon): the origin is unknown, the labels stay plain.

export function aliasesCellText(aliases: readonly string[], network: readonly string[] | undefined): string {
  if (network === undefined) {
    return aliases.join(', ');
  }
  const fromNetwork = new Set(network);
  return aliases.map((a) => (fromNetwork.has(a) ? a : `${a} (this machine only)`)).join(', ');
}
