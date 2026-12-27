// The life of a request in ONE table (allow-flow-ux.md, "Vocabulary target", decision Q1): `Waiting` -> `Signed` -> `Delivered` -> `Installed` | `Not delivered: <cause>` | `Denied` | `Expired` |
// `Failed: <cause>`; a set adds `Partly allowed (n of m)`. The Requests page chips and `machine requests` print these words, from here, so they never drift apart.
// `Refused` (a request refused earlier, nobody waits for it) and `Answered` (a request that was answered a moment ago, the progress of its Allow not known here) are not steps of the life of an
// Allow: they are what the list shows BEFORE or AROUND it (recorded as a deviation in the spec).

export const LIFE_STATES = ['waiting', 'signed', 'delivered', 'installed', 'not-delivered', 'denied', 'expired', 'failed', 'partly-allowed', 'refused', 'answered'] as const;
export type LifeState = (typeof LIFE_STATES)[number];

const WORDS: Readonly<Record<LifeState, string>> = {
  waiting: 'Waiting',
  signed: 'Signed',
  delivered: 'Delivered',
  installed: 'Installed',
  'not-delivered': 'Not delivered',
  denied: 'Denied',
  expired: 'Expired',
  failed: 'Failed',
  'partly-allowed': 'Partly allowed',
  refused: 'Refused',
  answered: 'Answered',
};

/** The word of a state: the chip of the page and the section word of the CLI. */
export const lifeWord = (state: LifeState): string => WORDS[state];

export type LifeDetail = { state: Exclude<LifeState, 'not-delivered' | 'failed' | 'partly-allowed'> } | { state: 'not-delivered' | 'failed'; cause?: string } | { state: 'partly-allowed'; done?: number; of?: number };

/** The full text of a state: `Not delivered: <cause>`, `Failed: <cause>`, `Partly allowed (n of m)`. A state that needs its cause or its count and has none throws (no status without its why). */
export function lifeLabel(detail: LifeDetail): string {
  if (detail.state === 'not-delivered' || detail.state === 'failed') {
    if (detail.cause === undefined || detail.cause.trim() === '') {
      throw new Error(`the state "${lifeWord(detail.state)}" needs its cause: a status without a cause is a dead end`);
    }
    return `${lifeWord(detail.state)}: ${detail.cause.trim()}`;
  }
  if (detail.state === 'partly-allowed') {
    const { done, of } = detail;
    if (done === undefined || of === undefined || !Number.isInteger(done) || !Number.isInteger(of) || done < 0 || of < 1 || done > of) {
      throw new Error(`the state "Partly allowed" needs "done of of" (0 <= done <= of, of >= 1), got done=${String(done)} of=${String(of)}`);
    }
    return `${lifeWord('partly-allowed')} (${done} of ${of})`;
  }
  return lifeWord(detail.state);
}
