import type { PolicyBody } from '@wadeck-app/machine-core';
import type { SummaryDomain } from './domains.js';

// What the extension window shows for one signature, as data. Built ONLY from the canonical body (never from text the page supplied): see summary.ts.

export interface SummaryPlaceholder {
  kind: 'placeholder';
  /** `<label:type>` as written in the template. */
  text: string;
  label: string;
  /** What the placeholder accepts, in words (the same helper as the Allow dialog). */
  accepts: string;
  example: string;
}
export type SummarySegment = { kind: 'text'; text: string } | SummaryPlaceholder;

/** `unchanged`: an entry the previous policy already had; the window folds these. */
export type LineKind = 'title' | 'field' | 'section' | 'entry' | 'detail' | 'note' | 'omitted' | 'not-shown' | 'unchanged';

export interface SummaryLine {
  kind: LineKind;
  indent: number;
  /** Plain ASCII; every value taken from the body is quoted and escaped. Without the [WIDENS] marker (see `widens`). */
  text: string;
  /** This line grants or extends a right: the UI must make it stand out. */
  widens: boolean;
  /** Entry lines of a typed command: the command cut into text and typed placeholders. */
  segments?: SummarySegment[];
  /** Compared with a previous policy: this line is a change, said here in one short sentence (kind and old -> new first, the command last). */
  change?: string;
}

export interface Summary {
  domain: SummaryDomain;
  lines: SummaryLine[];
  /** The whole summary as text (every line, indented, the widening ones prefixed `[WIDENS] `): what the golden tests pin. */
  text: string;
  /** Something in the signed document grants or extends a right. */
  widens: boolean;
  /** How many items (commands) are granted: every allowed command counts, shown or not. */
  widenCount: number;
  /** Items not shown because of the budget (never silent: each has an `omitted` line). */
  omitted: number;
  /** Of `omitted`, how many grant a right. */
  omittedWidening: number;
  /** Part of what is signed cannot be shown (the sealed content of a document). */
  blind: boolean;
  /** Nothing is hidden: no omitted item and not blind. */
  complete: boolean;
  /** One entry per thing that is signed but not on screen, in words. */
  notShown: string[];
  /**
   * policy/v1 only. What changed against the baseline (the last policy the extension signed itself); `null` when there is none (every allowed command is then
   * shown as granted). `otherWidened`: peer lists dropped and blocked commands removed (they widen without being an added command). Absent for the other domains.
   */
  baseline?: PolicyBaselineInfo | null;
}

export interface PolicyBaselineInfo {
  version: number;
  added: number;
  removed: number;
  /** Entries kept with another lifetime or other limits. */
  changed: number;
  unchanged: number;
  otherWidened: number;
}

export interface SummaryOptions {
  /** Epoch seconds, from the extension (never from the page): decides "expired" wording only. */
  now: number;
  /** Items shown per list (commands per list, peer lists, ...). Default 30. `Infinity` shows everything. */
  maxItemsPerSection?: number;
  /**
   * policy/v1 only: the last policy the caller signed and verified itself for the same target and admin key (spec browser-signer-extension.md section 18). Never
   * a body a page sent. Its `version` must equal `baseVersion` of the body, else the summary refuses (throws): the caller decides whether a baseline applies.
   */
  baseline?: PolicyBody;
  /** policy/v1 without `baseline`: why there is none, said in the first note of the summary. */
  noBaselineReason?: string;
}

export const DEFAULT_MAX_ITEMS = 30;

export const WIDENS_MARKER = '[WIDENS] ';

/** JSON string with every non-ASCII character escaped: two different strings never look the same, and no value can break out of its quotes. */
export function esc(value: string): string {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export const iso = (epochSeconds: number): string => new Date(epochSeconds * 1000).toISOString().replace('.000Z', 'Z');

export const plural = (n: number, one: string, many: string = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Collects the lines and the counters of one summary. */
export class SummaryBuilder {
  readonly lines: SummaryLine[] = [];
  widenCount = 0;
  omitted = 0;
  omittedWidening = 0;
  blind = false;
  readonly notShown: string[] = [];
  baseline: PolicyBaselineInfo | null | undefined;

  add(kind: LineKind, indent: number, text: string, widens = false, segments?: SummarySegment[], change?: string): void {
    this.lines.push({ kind, indent, text, widens, ...(segments === undefined ? {} : { segments }), ...(change === undefined ? {} : { change }) });
  }

  build(domain: SummaryDomain, widens: boolean): Summary {
    const text = this.lines.map(l => `${'  '.repeat(l.indent)}${l.widens ? WIDENS_MARKER : ''}${l.text}`).join('\n');
    return {
      domain,
      lines: this.lines,
      text,
      widens,
      widenCount: this.widenCount,
      omitted: this.omitted,
      omittedWidening: this.omittedWidening,
      blind: this.blind,
      complete: this.omitted === 0 && !this.blind,
      notShown: this.notShown,
      ...(this.baseline === undefined ? {} : { baseline: this.baseline }),
    };
  }
}
