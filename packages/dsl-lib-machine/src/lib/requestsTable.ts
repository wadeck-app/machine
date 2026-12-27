import { lifeWord } from '@wadeck-app/machine-core/src/lifeStatus.js';
import { agoText } from './agoText.js';

// The model of the ONE table of the Requests page, without React: one entry per request, whatever its state.

export type RequestState = 'waiting' | 'answered' | 'refused';

export const STATE_LABEL: Readonly<Record<RequestState, string>> = { waiting: lifeWord('waiting'), answered: lifeWord('answered'), refused: lifeWord('refused') };

export type RequestEntry = {
  /** Unique in the table; what the checkbox and the sort use. */
  key: string;
  /** A request of one command, or a set of commands asked in one request. */
  kind: 'single' | 'set';
  state: RequestState;
  /** The machine that asked. */
  from: string;
  /** The machine that holds the request (the one an Allow signs for). */
  to: string;
  shell: string;
  /** The command, or the name of the set. */
  command: string;
  /** A set: how many commands it holds. */
  commandCount?: number;
  /** A set with entries already allowed: how many it holds in all (`commandCount` is what is left to decide). */
  commandTotal?: number;
  /** What the text search looks at when it is more than `command` (the entries of a set). */
  searchText?: string;
  timesText: string;
  /** Epoch milliseconds of the ask (waiting) or of the last refusal; undefined when the daemon gave no time. */
  askedAtMs: number | undefined;
  /** What to show when the time is not known (the daemon's own text, possibly empty). */
  askedFallback: string;
  canAllow: boolean;
};

export type StateFilter = 'all' | 'waiting' | 'refused';

const pad = (n: number): string => String(n).padStart(2, '0');
const exactTime = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** The Asked cell: the age, with the exact time as its title. Never an invented age: no time known means the daemon's text, or "unknown". */
export function askedCell(entry: Pick<RequestEntry, 'askedAtMs' | 'askedFallback'>, nowMs: number): { text: string; title: string } {
  if (entry.askedAtMs === undefined) {
    return { text: entry.askedFallback === '' ? 'unknown' : entry.askedFallback, title: 'the exact time is not known' };
  }
  return { text: agoText(Math.max(0, (nowMs - entry.askedAtMs) / 1000)), title: exactTime(entry.askedAtMs) };
}

/** The text search of the page: the command only. */
export const entryMatches = (entry: Pick<RequestEntry, 'command' | 'searchText'>, query: string): boolean => {
  const q = query.trim().toLowerCase();
  return q === '' || (entry.searchText ?? entry.command).toLowerCase().includes(q);
};

/** The tooltip of the Type badge: what the row is, in full. */
export const typeText = (entry: Pick<RequestEntry, 'kind' | 'commandCount'>): string => (entry.kind === 'single' ? 'One command' : 'A set of commands sent with machine batch-allow');

/** The word of the Type badge. */
export const typeBadge = (kind: RequestEntry['kind']): string => (kind === 'single' ? 'Single' : 'Batch');

/** A request answered a moment ago was waiting: it stays under "Waiting". */
export function filterEntries<E extends Pick<RequestEntry, 'state' | 'command' | 'searchText'>>(entries: E[], filter: { state: StateFilter; query: string }): E[] {
  return entries.filter((e) => (filter.state === 'all' || (filter.state === 'waiting' ? e.state !== 'refused' : e.state === 'refused')) && entryMatches(e, filter.query));
}

/** What the batch bar acts on: the ticked requests that are still in the table, split by what Allow and Deny do with them (an answered one has its own progress). */
export function selectionOf<E extends Pick<RequestEntry, 'key' | 'state' | 'kind'>>(entries: E[], ticked: ReadonlySet<string>): { waiting: E[]; refused: E[]; count: number } {
  const waiting = entries.filter((e) => ticked.has(e.key) && e.kind === 'single' && e.state === 'waiting');
  const refused = entries.filter((e) => ticked.has(e.key) && e.kind === 'single' && e.state === 'refused');
  return { waiting, refused, count: waiting.length + refused.length };
}

/** The most badges a row shows inline under its command: the others are in the Details of the row (word budget of the page). */
export const MAX_INLINE_BADGES = 2;

/** The muted suffix after the command: "x2" when the request was seen more than once, nothing for one time or for a reported notice (no caption that says the same on every row). */
export function timesCaption(timesText: string): string {
  const m = /^(\d+) times?$/.exec(timesText);
  return m !== null && Number(m[1]) > 1 ? `x${m[1]}` : '';
}
