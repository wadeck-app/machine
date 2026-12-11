// The What sentence of a history row on the Requests page: at most HISTORY_WORDS tokens. The whole sentence stays in the tooltip of the cell (the Activity page and
// `machine requests` keep it whole). BROWSER-SAFE.

export const HISTORY_WORDS = 10;
const HEAD = 6;
const TAIL = HISTORY_WORDS - HEAD - 1;

/**
 * `text` as is when it has HISTORY_WORDS words or fewer, else its first words, "..." and its last words: the end of a sentence of the log is the command it is about
 * (`Refused: ...: sh "df -h"`), the part to keep.
 */
export function shortHistorySentence(text: string): string {
  const words = text.trim().split(/\s+/);
  return words.length <= HISTORY_WORDS ? text : `${words.slice(0, HEAD).join(' ')} ... ${words.slice(-TAIL).join(' ')}`;
}

/** The tooltip of the What cell: the whole sentence when it was cut, then the raw event line; undefined when there is nothing to say. */
export function historyTextTitle(full: string, short: string, raw: string | undefined): string | undefined {
  if (short === full) {
    return raw;
  }
  return raw === undefined ? full : `${full} [${raw}]`;
}
