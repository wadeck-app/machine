// The `Next:` block of the screens: a title line, then one indented line per step. A command is never in the middle of a sentence.
// A step is a plain line, or a `[command, note]` pair: the notes of the pairs start on one column.

export type NextStep = string | readonly [command: string, note: string];

const GAP = 3;

/** The lines of the block (no surrounding line break): for callers that build an array of lines. */
export function nextLines(steps: readonly NextStep[], title = 'Next:'): string[] {
  if (steps.length === 0) {
    throw new Error('internal: a Next block needs at least one step');
  }
  const width = Math.max(0, ...steps.map((s) => (typeof s === 'string' ? 0 : s[0].length)));
  return [`  ${title}`, ...steps.map((s) => (typeof s === 'string' ? `    ${s}` : `    ${s[0].padEnd(width + GAP)}${s[1]}`))];
}

/** The block as text: a blank line before, a line break after. */
export function nextBlock(steps: readonly NextStep[], title = 'Next:'): string {
  return `\n${nextLines(steps, title).join('\n')}\n`;
}
