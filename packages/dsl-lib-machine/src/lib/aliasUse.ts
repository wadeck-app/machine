// The command aliases a command text USES: `<@flow> show` uses `flow`. One grammar, shared by the rows of a set and the dialog notes (command-aliases.md).

export type AliasUsePart = { kind: 'text'; text: string } | { kind: 'alias'; name: string };

const ALIAS = /<@([a-z][a-z0-9_-]*)>/g;

/** The names a text uses, once each, in order of appearance. */
export function aliasNamesOf(text: string): string[] {
  return [...new Set([...text.matchAll(ALIAS)].map((m) => m[1] as string))];
}

/** The text cut around its alias tokens: `a <@x> b` is text `a `, alias `x`, text ` b`. Joining the parts back (`<@name>` for an alias) gives the text again. */
export function splitAliasUse(text: string): AliasUsePart[] {
  const parts: AliasUsePart[] = [];
  let last = 0;
  for (const m of text.matchAll(ALIAS)) {
    const at = m.index as number;
    if (at > last) {
      parts.push({ kind: 'text', text: text.slice(last, at) });
    }
    parts.push({ kind: 'alias', name: m[1] as string });
    last = at + m[0].length;
  }
  if (last < text.length) {
    parts.push({ kind: 'text', text: text.slice(last) });
  }
  return parts;
}
