// The closed field list of an allow entry that accepts JSON on stdin (MACH-331, "What machine checks"). Pure, no Node import: imported by path from browser code
// through inputDeclaration.ts. It bounds the SHAPE of a payload: a `text` field still carries any sentence, so a receiver never executes it.
import { isRecord } from './isRecord.js';
import { NAME_MAX, TemplateError, checkValue, describeType, durationSeconds, parseTypeSpec } from './typedParams.js';

export type InputFieldType =
  | { kind: 'enum'; values: string[] }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'name' | 'uuid' | 'hexid' | 'duration' | 'port' }
  | { kind: 'text'; max: number }
  | { kind: 'list'; max: number; fields: InputField[] };

export interface InputField {
  key: string;
  type: InputFieldType;
  /** `true` or absent: one spelling. */
  optional?: true;
}

export class InputDeclarationError extends Error {}

export const INPUT_MAX_FIELDS = 64;
export const INPUT_MAX_LIST_ITEMS = 1000;
/** `text(max)` cannot exceed the payload ceiling (512 KiB). */
export const INPUT_MAX_TEXT = 512 * 1024;
/** A `hexid` has no declared length here (a commit is 7 or 40 digits). */
const HEXID_MIN_LENGTH = 4;
const HEXID_MAX_LENGTH = 64;

/** The only keys a list may declare, and the only payload keys a message ever prints. */
const FIELD_KEY = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'];
export const isFieldKey = (key: string): boolean => FIELD_KEY.test(key) && !RESERVED_KEYS.includes(key);

const TYPE_KEYS: Record<InputFieldType['kind'], readonly string[]> = {
  enum: ['values'],
  int: ['min', 'max'],
  name: [],
  uuid: [],
  hexid: [],
  duration: [],
  port: [],
  text: ['max'],
  list: ['max', 'fields'],
};

function exactKeys(value: Record<string, unknown>, keys: readonly string[], what: string): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      throw new InputDeclarationError(`${what}: unknown property "${key}" (accepted: ${keys.join(', ')})`);
    }
  }
}

function wholeFrom1(value: unknown, limit: number, what: string): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > limit) {
    throw new InputDeclarationError(`${what}: max must be a whole number from 1 to ${limit}`);
  }
}

function assertType(type: unknown, what: string, inList: boolean): void {
  if (!isRecord(type) || typeof type.kind !== 'string' || !Object.hasOwn(TYPE_KEYS, type.kind)) {
    throw new InputDeclarationError(`${what}: type must be an object whose kind is one of ${Object.keys(TYPE_KEYS).join(', ')}`);
  }
  const kind = type.kind as InputFieldType['kind'];
  exactKeys(type, ['kind', ...TYPE_KEYS[kind]], `${what} (${kind})`);
  if (kind === 'int') {
    const { min, max } = type;
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || (min as number) > (max as number)) {
      throw new InputDeclarationError(`${what}: int needs whole numbers min and max, min not above max`);
    }
  } else if (kind === 'text') {
    wholeFrom1(type.max, INPUT_MAX_TEXT, what);
  } else if (kind === 'enum') {
    const values = type.values;
    // A "|" would split one member into two in the template syntax reused below.
    if (!Array.isArray(values) || values.length === 0 || !values.every((v): v is string => typeof v === 'string' && !v.includes('|'))) {
      throw new InputDeclarationError(`${what}: enum values must be a non-empty list of enum members (texts without "|")`);
    }
    try {
      parseTypeSpec(`enum(${values.join('|')})`);
    } catch (e) {
      if (e instanceof TemplateError) {
        throw new InputDeclarationError(`${what}: ${e.detail}`);
      }
      throw e;
    }
  } else if (kind === 'list') {
    if (inList) {
      throw new InputDeclarationError(`${what}: a list inside a list is not accepted, fields go one level only`);
    }
    wholeFrom1(type.max, INPUT_MAX_LIST_ITEMS, what);
    assertFields(type.fields, what, true);
  }
}

function assertFields(value: unknown, what: string, inList: boolean): void {
  if (!Array.isArray(value)) {
    throw new InputDeclarationError(`${what}: fields must be a list`);
  }
  if (value.length === 0) {
    throw new InputDeclarationError(`${what}: fields must name at least one field (leave fields out to keep the JSON open)`);
  }
  if (value.length > INPUT_MAX_FIELDS) {
    throw new InputDeclarationError(`${what}: fields holds at most ${INPUT_MAX_FIELDS} fields`);
  }
  const seen = new Set<string>();
  for (const field of value as unknown[]) {
    if (!isRecord(field)) {
      throw new InputDeclarationError(`${what}: every field must be an object`);
    }
    exactKeys(field, ['key', 'type', 'optional'], `${what}: a field`);
    const key = field.key;
    if (typeof key !== 'string' || !isFieldKey(key)) {
      throw new InputDeclarationError(`${what}: a field key must be 1 to 64 letters, digits, _ or -, not starting with a digit or -, and not ${RESERVED_KEYS.join(', ')}`);
    }
    if (seen.has(key)) {
      throw new InputDeclarationError(`${what}: the field "${key}" is written twice`);
    }
    seen.add(key);
    if ('optional' in field && field.optional !== true) {
      throw new InputDeclarationError(`${what}: optional of the field "${key}" must be true or left out`);
    }
    assertType(field.type, `${what}: field ${key}.${key}`, inList);
  }
}

/** Validates a signed field list: exact keys, bounds. Throws an InputDeclarationError naming the field. */
export function assertInputFields(value: unknown, what: string): asserts value is InputField[] {
  assertFields(value, what, false);
}

/** One text per list whatever the property order of its objects; the order of the fields is kept. */
export function canonicalFields(fields: readonly InputField[] | undefined): string {
  if (fields === undefined) {
    return '';
  }
  return JSON.stringify(
    fields.map(({ key, type, optional }) => [
      key,
      optional === true,
      type.kind,
      type.kind === 'enum' ? type.values : type.kind === 'int' ? [type.min, type.max] : type.kind === 'text' ? type.max : type.kind === 'list' ? [type.max, canonicalFields(type.fields)] : null,
    ]),
  );
}

function ruleText(type: InputFieldType): string {
  switch (type.kind) {
    case 'enum':
      return type.values.join('|');
    case 'int':
      return `int ${type.min}..${type.max}`;
    case 'text':
      return `text <=${type.max}`;
    case 'list':
      return `list <=${type.max} of (${describeFields(type.fields)})`;
    case 'hexid':
      return 'hex id';
    case 'name':
    case 'uuid':
    case 'duration':
    case 'port':
      return type.kind;
  }
}

/** What a refused value must be, in words that say how to write it. */
function expected(type: InputFieldType): string {
  switch (type.kind) {
    case 'name':
      return describeType({ kind: 'name', max: NAME_MAX, dot: false, depth: 0 });
    case 'uuid':
      return describeType({ kind: 'uuid' });
    case 'duration':
      return 'a duration written as one number then s, m, h or d';
    case 'hexid':
      return `${HEXID_MIN_LENGTH} to ${HEXID_MAX_LENGTH} lower-case hexadecimal digits`;
    case 'enum':
    case 'int':
    case 'port':
    case 'text':
    case 'list':
      return ruleText(type);
  }
}

/** Every field, "?" marking an optional one: what is signed is what is shown. */
export const describeFields = (fields: readonly InputField[]): string => fields.map((f) => `${f.key}${f.optional ? '?' : ''}: ${ruleText(f.type)}`).join(', ');

/** The fields a row (a table row, a listing of `machine requests`) has room for; the opened view shows them all. */
export const ROW_FIELDS = 4;

/** One field as the owner reads it in a list. */
export interface FieldRule {
  /** `tasks[].title` for a field of a list item. */
  key: string;
  rule: string;
  optional: boolean;
  /** `delay?: duration` ("?" marks an optional one). */
  text: string;
}

/** Every field, one line each; the fields of a list item follow their list. */
export function fieldRules(fields: readonly InputField[], prefix = ''): FieldRule[] {
  return fields.flatMap(({ key, type, optional }) => {
    const rule = type.kind === 'enum' ? type.values.join(' | ') : type.kind === 'list' ? `list <=${type.max}` : ruleText(type);
    const name = `${prefix}${key}`;
    const line: FieldRule = { key: name, rule, optional: optional === true, text: `${name}${optional ? '?' : ''}: ${rule}` };
    return type.kind === 'list' ? [line, ...fieldRules(type.fields, `${name}[].`)] : [line];
  });
}

export type FieldCause = 'unknown' |'duplicate' | 'missing' | 'type';
export interface FieldProblem {
  cause: FieldCause;
  /** Path of the key (`items[0].id`); absent when the key of the payload is not a field name: payload content is never printed (R4). */
  key?: string;
  message: string;
}

export function fieldProblem(cause: FieldCause, key: string | undefined, rule?: string): FieldProblem {
  const named = key === undefined ? 'a key that is not a field name' : `the key "${key}"`;
  // @formatter:off
  const text: Record<FieldCause, string> = {
    unknown: `${named} is not in the field list of this command: remove it`,
    duplicate: `${named} appears twice in one object: send it once`,
    missing: `${named} is required by the field list of this command and missing: add it`,
    type: `${key === undefined ? 'the payload' : named} must be ${rule}`,
  };
  // @formatter:on
  return { cause, ...(key === undefined ? {} : { key }), message: text[cause] };
}

function fits(value: unknown, type: InputFieldType): boolean {
  switch (type.kind) {
    case 'enum':
      return type.values.includes(value as string);
    case 'int':
    case 'port': {
      const [min, max] = type.kind === 'int' ? [type.min, type.max] : [1, 65535];
      return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
    }
    case 'text':
      return typeof value === 'string' && value.length <= type.max;
    case 'list':
      return Array.isArray(value) && value.length <= type.max;
    case 'duration':
      return typeof value === 'string' && durationSeconds(value).ok;
    // A payload value is never a path or a shell argument: no reserved device names, hence 'posix'.
    case 'name':
      return typeof value === 'string' && checkValue({ kind: 'name', max: NAME_MAX, dot: false, depth: 0 }, value, 'posix').ok;
    case 'uuid':
      return typeof value === 'string' && checkValue({ kind: 'uuid' }, value, 'posix').ok;
    case 'hexid':
      return typeof value === 'string' && value.length >= HEXID_MIN_LENGTH && value.length <= HEXID_MAX_LENGTH && checkValue({ kind: 'hexid', n: value.length }, value, 'posix').ok;
  }
}

/** The first thing `value` (a parsed payload) breaks of a closed field list, or undefined. */
export function checkFields(value: unknown, fields: readonly InputField[], path = ''): FieldProblem | undefined {
  if (!isRecord(value)) {
    return fieldProblem('type', path === '' ? undefined : path.slice(0, -1), 'a JSON object');
  }
  for (const key of Object.keys(value)) {
    if (!fields.some((f) => f.key === key)) {
      return fieldProblem('unknown', isFieldKey(key) ? `${path}${key}` : undefined);
    }
  }
  for (const { key, type, optional } of fields) {
    if (!Object.hasOwn(value, key)) {
      if (optional !== true) {
        return fieldProblem('missing', `${path}${key}`);
      }
      continue;
    }
    const v = value[key];
    if (!fits(v, type)) {
      return fieldProblem('type', `${path}${key}`, expected(type));
    }
    if (type.kind === 'list') {
      for (const [i, item] of (v as unknown[]).entries()) {
        const problem = checkFields(item, type.fields, `${path}${key}[${i}].`);
        if (problem !== undefined) {
          return problem;
        }
      }
    }
  }
  return undefined;
}
