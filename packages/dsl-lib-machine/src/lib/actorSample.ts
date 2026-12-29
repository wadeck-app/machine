import type { InputDeclaration } from '@wadeck-app/machine-core';
import type { InputField } from '@wadeck-app/machine-core/src/inputFields.js';
import { isRecord, parseJsonObject } from '@wadeck-app/machine-core/src/isRecord.js';
import type { TableRow } from './requestsTableRows.js';

// MACH-329: how the Requests table draws the requests that carry a SAMPLE actor (data scenario only). Nothing here is read, signed or sent.
// Their field lists are real declarations (`inputDecl.fields`, FieldList.tsx); only the actor and the payload are sample data.

/** One stable badge hue per sample actor. */
const HUES: Record<string, number> = { task: 215, flow: 285, queue: 35 };

export function actorHue(actor: string): number {
  const hue = HUES[actor];
  if (hue === undefined) {
    throw new Error(`no badge colour for the sample actor "${actor}": add it to HUES in dsl-lib-machine/src/lib/actorSample.ts`);
  }
  return hue;
}

/** What one payload holds, by field key (the keys of `fieldRules`); an absent field has no value. */
export function fieldValues(fields: readonly InputField[], payload: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (list: readonly InputField[], values: ReadonlyArray<Record<string, unknown>>, prefix: string): void => {
    for (const { key, type } of list) {
      const sent = values.map((v) => v[key]).filter((v) => v !== undefined);
      if (sent.length === 0) {
        continue;
      }
      if (type.kind === 'list') {
        const items = sent.flat().filter(isRecord);
        out.set(`${prefix}${key}`, `${items.length} items`);
        walk(type.fields, items, `${prefix}${key}[].`);
      } else {
        out.set(`${prefix}${key}`, sent.join('; '));
      }
    }
  };
  walk(fields, [parseJsonObject(payload, 'the sample payload')], '');
  return out;
}

export interface ActorMessage {
  actor: string;
  command: string;
  /** The stdin of this request. */
  payload?: string;
  /** The rule on stdin of the request. */
  decl?: InputDeclaration;
}

const messageOf = (row: TableRow): ActorMessage | undefined => {
  const held = row.src.kind === 'held' ? row.src.row : undefined;
  if (held?.actorSample === undefined) {
    return undefined;
  }
  const { actor, payload } = held.actorSample;
  return { actor, command: held.command, ...(payload !== undefined ? { payload } : {}), ...(held.inputDecl !== undefined ? { decl: held.inputDecl } : {}) };
};

// Allow opens a look-alike and Deny is off: nothing of a sample row reaches the daemon.
function sampleRow(row: TableRow, sample: ActorMessage): TableRow {
  const allowable = !row.expired;
  return { ...row, sample, showAllow: true, showDeny: true, showDismiss: false, canAllow: true, allowable, denyable: false, selectable: allowable, allowOff: '', whyNot: '' };
}

/** The rows of the table with those carrying an actor marked as samples; the other rows are returned as they are. */
export function withActorSamples(rows: readonly TableRow[]): TableRow[] {
  return rows.map((row) => {
    const message = messageOf(row);
    return message === undefined ? row : sampleRow(row, message);
  });
}
