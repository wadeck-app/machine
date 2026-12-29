import { describe, expect, it } from 'vitest';
import { assertInputDeclaration, describeInput, inputEqual, type InputDeclaration } from './inputDeclaration.js';
import type { InputField } from './inputFields.js';
import { checkAbsentInput, checkInputPayload } from './stdinInput.js';

const fields: InputField[] = [
  { key: 'title', type: { kind: 'text', max: 10 } },
  { key: 'priority', type: { kind: 'enum', values: ['low', 'high'] } },
  { key: 'order', type: { kind: 'int', min: -1, max: 9 }, optional: true },
  { key: 'project', type: { kind: 'name' }, optional: true },
  { key: 'assignee', type: { kind: 'uuid' }, optional: true },
  { key: 'commit', type: { kind: 'hexid' }, optional: true },
  { key: 'delay', type: { kind: 'duration' }, optional: true },
  { key: 'port', type: { kind: 'port' }, optional: true },
  { key: 'items', type: { kind: 'list', max: 2, fields: [{ key: 'id', type: { kind: 'name' } }] }, optional: true },
];
/** `null`: no field list (`undefined` would take the default one). */
const decl = (f: InputField[] | null = fields): InputDeclaration => ({ format: 'json', maxBytes: 4096, chars: ['json', 'utf8-text'], ...(f === null ? {} : { fields: f }) });
const signed = (f: unknown): unknown => ({ format: 'json', maxBytes: 100, chars: ['json', 'utf8-text'], fields: f });
const check = (text: string, d: InputDeclaration = decl()) => checkInputPayload(new TextEncoder().encode(text), d);
const base = { title: 'a', priority: 'low' };
const withKey = (extra: Record<string, unknown>): string => JSON.stringify({ ...base, ...extra });

describe('assertInputDeclaration: fields', () => {
  it('accepts every type', () => {
    expect(() => assertInputDeclaration(signed(fields), 'defaults')).not.toThrow();
  });
  const f = (type: unknown, extra: object = {}): unknown => [{ key: 'a', type, ...extra }];
  it.each([
    ['not a list', {}, /fields .*list/],
    ['empty list', [], /at least one/],
    ['too many fields', Array.from({ length: 65 }, (_, i) => ({ key: `k${i}`, type: { kind: 'name' } })), /at most 64/],
    ['not an object', ['a'], /object/],
    ['unknown field key', f({ kind: 'name' }, { extra: 1 }), /"extra"/],
    ['bad key', [{ key: 'a b', type: { kind: 'name' } }], /key/],
    ['reserved key', [{ key: 'constructor', type: { kind: 'name' } }], /key/],
    ['key twice', [...(f({ kind: 'name' }) as unknown[]), ...(f({ kind: 'uuid' }) as unknown[])], /twice/],
    ['optional false', f({ kind: 'name' }, { optional: false }), /optional/],
    ['unknown kind', f({ kind: 'date' }), /kind/],
    ['unknown type key', f({ kind: 'name', max: 3 }), /"max"/],
    ['enum empty', f({ kind: 'enum', values: [] }), /values/],
    ['enum member with a bar', f({ kind: 'enum', values: ['a|b'] }), /a\.a.*enum/],
    ['enum twice', f({ kind: 'enum', values: ['a', 'a'] }), /twice/],
    ['int without bounds', f({ kind: 'int', min: 1 }), /min.*max/],
    ['int min above max', f({ kind: 'int', min: 2, max: 1 }), /min/],
    ['int fraction', f({ kind: 'int', min: 0, max: 1.5 }), /whole/],
    ['text max 0', f({ kind: 'text', max: 0 }), /max/],
    ['list max too big', f({ kind: 'list', max: 1001, fields: f({ kind: 'name' }) }), /1000/],
    ['list of list', f({ kind: 'list', max: 1, fields: f({ kind: 'list', max: 1, fields: f({ kind: 'name' }) }) }), /one level/],
  ])('refuses %s', (_name, value, message) => {
    expect(() => assertInputDeclaration(signed(value), 'defaults')).toThrow(message);
  });
  it('refuses fields on format text, and an undefined value', () => {
    expect(() => assertInputDeclaration({ format: 'text', maxBytes: 9, chars: ['letters'], fields }, 'defaults')).toThrow(/json/);
    expect(() => assertInputDeclaration(signed(undefined), 'defaults')).toThrow(/omitted/);
  });
});

describe('inputEqual and describeInput: fields', () => {
  it('any change of the list is another declaration', () => {
    expect(inputEqual(decl(), decl(structuredClone(fields)))).toBe(true);
    expect(inputEqual(decl(), decl(null))).toBe(false);
    expect(inputEqual(decl(), decl(fields.slice(0, -1)))).toBe(false);
    for (const change of [{ optional: true as const }, { type: { kind: 'text' as const, max: 11 } }, { key: 'name' }]) {
      expect(inputEqual(decl(), decl([{ ...fields[0]!, ...change }, ...fields.slice(1)]))).toBe(false);
    }
  });
  it('does not depend on the property order of the objects', () => {
    expect(inputEqual(decl([{ key: 'a', type: { kind: 'int', min: 0, max: 1 } }]), decl([{ type: { max: 1, min: 0, kind: 'int' }, key: 'a' }]))).toBe(true);
  });
  it('describes every field', () => {
    expect(describeInput(decl())).toBe(
      'stdin: json, json+utf8-text, up to 4 KiB, only the fields: title: text <=10, priority: low|high, order?: int -1..9, project?: name, assignee?: uuid, commit?: hex id, delay?: duration, port?: port, items?: list <=2 of (id: name)',
    );
  });
});

describe('checkInputPayload: closed field list', () => {
  it('accepts a payload inside the list', () => {
    const all = { order: -1, project: 'p_1-a', assignee: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', commit: '5c254b9', delay: '5m', port: 65535, items: [{ id: 'x' }, { id: 'y' }] };
    expect(check(withKey(all))).toEqual({ ok: true });
  });
  it.each([
    ['unknown', withKey({ extra: 1 }), 'extra'],
    ['unknown', withKey({ items: [{ id: 'x', more: 1 }] }), 'items[0].more'],
    ['missing', JSON.stringify({ title: 'a' }), 'priority'],
    ['missing', withKey({ items: [{}] }), 'items[0].id'],
    ['duplicate', '{"title":"a","priority":"low","title":"b"}', 'title'],
    ['duplicate', '{"title":"a","priority":"low","items":[{"id":"x","\\u0069d":"y"}]}', 'id'],
    ['type', withKey({ title: 'x'.repeat(11) }), 'title'],
    ['type', withKey({ priority: 'mid' }), 'priority'],
    ['type', withKey({ order: 10 }), 'order'],
    ['type', withKey({ order: '1' }), 'order'],
    ['type', withKey({ order: 1.5 }), 'order'],
    ['type', withKey({ project: 'a b' }), 'project'],
    ['type', withKey({ assignee: 'nope' }), 'assignee'],
    ['type', withKey({ commit: 'abc' }), 'commit'],
    ['type', withKey({ delay: '5' }), 'delay'],
    ['type', withKey({ port: 0 }), 'port'],
    ['type', withKey({ items: [{ id: 'x' }, { id: 'y' }, { id: 'z' }] }), 'items'],
    ['type', withKey({ items: ['x'] }), 'items[0]'],
    ['type', withKey({ title: null }), 'title'],
  ])('refuses %s: %s', (cause, text, key) => {
    const r = check(text);
    expect(r).toMatchObject({ ok: false, reason: 'input-format', cause, key });
    expect((r as { message: string }).message).toContain(`"${key}"`);
  });
  it('refuses a payload that is not an object', () => {
    expect(check('[1]')).toMatchObject({ ok: false, cause: 'type' });
  });
  it('never prints a key that does not look like a field name', () => {
    const r = check(withKey({ 'secret value!': 1 }));
    expect(r).toMatchObject({ ok: false, cause: 'unknown' });
    expect((r as { message: string }).message).not.toContain('secret');
    expect(r).not.toHaveProperty('key');
  });
  it('an entry without a list stays open', () => {
    expect(check('{"anything":[1]}', decl(null))).toEqual({ ok: true });
  });
});

describe('checkAbsentInput: a call without payload', () => {
  it('is refused when a field is required, naming the first one', () => {
    expect(checkAbsentInput(decl())).toMatchObject({ ok: false, reason: 'input-format', cause: 'missing', key: 'title' });
  });
  it('is accepted without a list, or when every field is optional', () => {
    expect(checkAbsentInput(decl(null))).toEqual({ ok: true });
    expect(checkAbsentInput(decl([{ key: 'a', type: { kind: 'name' }, optional: true }]))).toEqual({ ok: true });
  });
});
