import type { SourceError } from './loadFailure.js';
import { getErrorMessage } from '@wadeck-app/machine-core/src/errors.js';

// The model of the Activity page: the rows and pages the route answers, the filters, and the address / route URL they make (pure: the component only reads and writes them).

export type ActivityRowData = {
  key: string;
  /** ISO 8601, UTC: shown as the tooltip of the age. */
  ts: string;
  whenText: string;
  direction: 'sent' | 'received';
  directionText: string;
  fromText: string;
  toText: string;
  shell: string;
  command: string;
  /** Received: what the command alias of `command` stood for when it ran. */
  expanded?: string;
  outcome: string;
  /** The Result column: ran, refused (reason), denied, deadline, timeout, connection-lost, error (cause), unfinished. */
  resultText: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  /** The Exit column: the code, `timed out`, `killed`, or `-` when no command ran. */
  exitText: string;
  exitTone: 'ok' | 'fail' | 'none';
  exitTitle: string;
  /** The Ran for column (the direction and the shell are the second line of From -> To): the run time of the command on the target; a leading ~ marks an estimate. */
  ranText: string;
  ranDerived: boolean;
  ranTitle: string;
  /** The muted second line of the Ran for column: how long the request was held waiting for approval (`-`: not held). */
  waitedText: string;
  detailText: string;
  verified: boolean;
};

/** The answer of `GET /api/modules/machine/activity`. */
export interface ActivityPageData {
  machine: { uuid: string; name: string };
  rows: ActivityRowData[];
  total: number;
  /** False: the total is a lower bound (counting stopped at its budget). */
  totalExact: boolean;
  /** 1-based. */
  page: number;
  pageSize: number;
  pageCount: number;
  pageSizes: number[];
  counts: { sent: number; received: number };
  machines: string[];
  outcomes: string[];
  emptyMessage: string;
  chainText: string;
  notes: string[];
}

/** The sizes the backend accepts (machine-core ACTIVITY_PAGE_SIZES). */
export const PAGE_SIZES = [25, 50, 100];
export const DEFAULT_PAGE_SIZE = 25;

export interface Filters {
  direction: string;
  machine: string;
  outcome: string;
  since: string;
  text: string;
}

/** The options, plus the filter of the address when it is not one of them (a hand-edited link or a machine that left the log): the select shows it instead of a wrong choice. */
export function withCurrent(options: Array<{ value: string; label: string }>, current: string): Array<{ value: string; label: string }> {
  return current === '' || options.some((o) => o.value === current) ? options : [...options, { value: current, label: current }];
}

export const NO_FILTERS: Filters = { direction: '', machine: '', outcome: '', since: '', text: '' };
export const FILTER_KEYS = Object.keys(NO_FILTERS) as Array<keyof Filters>;

/** The page number the address says (`page`); anything that is not a whole number from 1 (a hand-edited link) is the first page. */
export function pageFromParam(value: string | null): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

/** The page size the address says (`pageSize`); one the page does not offer (a hand-edited link) is the default. */
export function sizeFromParam(value: string | null, defaultSize: number): number {
  const size = Number(value);
  return PAGE_SIZES.includes(size) ? size : defaultSize;
}

/** The text of a filter in the address, cut to what the page accepts. */
export const filterFromParam = (value: string | null): string => (value ?? '').slice(0, 100);

export function urlOf(filters: Filters, page: number, pageSize: number): string {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    if (filters[key] !== '') {
      params.set(key, filters[key]);
    }
  }
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  return `GET /api/modules/machine/activity?${params.toString()}`;
}

/** 1234567 -> "1,234,567". */
export const grouped = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** A failed read as the page's `$sourceErrors` carries it: the message and, when the fetcher gives one, the HTTP status. */
export function sourceErrorOf(e: unknown): SourceError {
  const status = typeof e === 'object' && e !== null ? (e as { status?: unknown }).status : undefined;
  const message = getErrorMessage(e);
  return typeof status === 'number' ? { message, status } : { message };
}
