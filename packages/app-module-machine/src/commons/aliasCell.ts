// The text of the Aliases cell of the Machines table: every alias a machine answers to. Every alias is a network alias (admin-signed, decision 116) and is plain; local
// aliases were removed (2026-11-29). BROWSER-SAFE (the scenario mock and the real route share it, so the two cannot drift).

export function aliasesCellText(aliases: readonly string[]): string {
  return aliases.join(', ');
}
