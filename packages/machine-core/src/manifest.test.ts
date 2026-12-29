import { describe, expect, it } from 'vitest';
import { formatManifestError, formatManifestSummary, MANIFEST_MAX_BYTES, MANIFEST_MAX_ENTRIES, MANIFEST_MAX_TEXT, parseManifest, summarizeManifest, type ManifestError, type ManifestResult } from './manifest.js';

// allow-set-request.md "Manifest format (v1)" (decisions 157 to 163), phase 1, the part that needs NO wire: a strict, pure validator and a summary.
// A manifest grants nothing and runs nothing: it is information that pre-fills an Allow. Every refusal names the entry, the field, the cause and the fix.

const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', text: 'flow status', ...over });
const doc = (entries: unknown, over: Record<string, unknown> = {}): string => JSON.stringify({ v: 1, name: 'task remote', entries, ...over });
const parse = (json: string, shell: 'sh' | 'ps' | 'cmd' | 'bash' = 'sh'): ManifestResult => parseManifest(json, shell);

function errorsOf(result: ManifestResult): ManifestError[] {
  if (result.ok) {
    throw new Error(`expected a refusal, the manifest was accepted: ${JSON.stringify(result.manifest)}`);
  }
  return result.errors;
}

function valid(json: string, shell: 'sh' | 'ps' | 'cmd' | 'bash' = 'sh'): Extract<ManifestResult, { ok: true }>['manifest'] {
  const r = parse(json, shell);
  if (!r.ok) {
    throw new Error(`expected a valid manifest: ${r.errors.map(formatManifestError).join(' | ')}`);
  }
  return r.manifest;
}

const firstMessage = (json: string): string => formatManifestError(errorsOf(parse(json))[0] as ManifestError);

describe('parseManifest: the valid document', () => {
  it('accepts the full example of the spec and returns it typed, in canonical form', () => {
    const json = JSON.stringify({
      v: 1,
      name: 'task remote',
      tool: 'task 2026.12.1',
      entries: [
        { id: 'flow-status', shell: 'sh', text: 'flow status', why: 'list the flows', times: 50, stdin: { format: 'json', chars: ['letters', 'digits', 'space', 'punct'], max: '64k' } },
        { id: 'flow-show', text: 'flow show <flowId:name> --json', for: '30d' },
      ],
    });
    const m = valid(json);
    expect(m.name).toBe('task remote');
    expect(m.tool).toBe('task 2026.12.1');
    expect(m.entries).toHaveLength(2);
    const first = m.entries[0];
    expect(first).toMatchObject({ index: 1, id: 'flow-status', shell: 'sh', shellFrom: 'entry', text: 'flow status', kind: 'exact', why: 'list the flows', times: 50 });
    // the declaration is the one of `machine admin allow --stdin json`: the json family is added, the order is canonical
    expect(first?.stdin).toEqual({ format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'punct', 'json'] });
    expect(m.entries[1]).toMatchObject({ index: 2, id: 'flow-show', shell: 'sh', shellFrom: 'default', kind: 'typed', for: '30d' });
  });

  it('an entry without shell takes the default shell given by the caller', () => {
    expect(valid(doc([entry()]), 'ps').entries[0]).toMatchObject({ shell: 'ps', shellFrom: 'default' });
    expect(valid(doc([entry({ shell: 'cmd' })]), 'ps').entries[0]).toMatchObject({ shell: 'cmd', shellFrom: 'entry' });
  });

  it('refuses an unknown default shell loudly (a programming error, never a fallback)', () => {
    expect(() => parseManifest(doc([entry()]), 'zsh' as never)).toThrow(/default shell "zsh"/);
  });

  it('accepts a text of exactly 512 characters and 50 entries', () => {
    const text = `echo ${'a'.repeat(MANIFEST_MAX_TEXT - 5)}`;
    expect(text).toHaveLength(512);
    expect(valid(doc([entry({ text })])).entries[0]?.text).toHaveLength(512);
    const many = Array.from({ length: MANIFEST_MAX_ENTRIES }, (_, i) => ({ id: `e-${i}`, text: `flow run ${i}-x` }));
    expect(valid(doc(many)).entries).toHaveLength(50);
  });

  it('accepts exactly 64 KiB (white space padding) and refuses one byte more, before parsing', () => {
    const base = doc([entry()]);
    const padded = (bytes: number): string => base + ' '.repeat(bytes - Buffer.byteLength(base));
    expect(Buffer.byteLength(padded(MANIFEST_MAX_BYTES))).toBe(65536);
    valid(padded(MANIFEST_MAX_BYTES));
    const over = errorsOf(parse(padded(MANIFEST_MAX_BYTES + 1)));
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ field: 'manifest' });
    expect(over[0]?.message).toContain('65537 bytes');
    expect(over[0]?.fix).toMatch(/at most 65536 bytes|64 KiB/);
  });

  it('counts BYTES, not characters (a manifest of multi-byte characters under 64K characters is still over)', () => {
    const json = `{"v":1,"name":"x","entries":[{"id":"a","text":"echo"}],"pad":"${'\u00e9'.repeat(33000)}"}`;
    expect(json.length).toBeLessThan(MANIFEST_MAX_BYTES);
    const e = errorsOf(parse(json));
    expect(e[0]?.message).toMatch(/bytes/);
    expect(e[0]?.field).toBe('manifest');
  });
});

describe('parseManifest: the document as a whole', () => {
  it.each([
    ['not JSON', '{nope'],
    ['empty', ''],
    ['only spaces', '   '],
    ['an array', '[]'],
    ['null', 'null'],
    ['a number', '12'],
    ['a string', '"x"'],
  ])('refuses %s with the cause and the fix', (_label, json) => {
    const e = errorsOf(parse(json));
    expect(e).toHaveLength(1);
    expect(e[0]?.field).toBe('manifest');
    expect(e[0]?.message.length).toBeGreaterThan(10);
    expect(e[0]?.fix.length).toBeGreaterThan(10);
  });

  it('names a byte order mark and says how to remove it', () => {
    const e = errorsOf(parse(`\uFEFF${doc([entry()])}`));
    expect(e[0]?.message).toMatch(/byte order mark/i);
    expect(e[0]?.fix).toMatch(/UTF-8 without BOM|remove/);
  });

  it('refuses nested garbage without crashing (deep arrays, deep objects)', () => {
    expect(errorsOf(parse('['.repeat(20000)))[0]?.field).toBe('manifest');
    // valid JSON, 5000 levels deep: refused as an unknown key (the document has the wrong shape), without a crash
    const deepObject = errorsOf(parse(`${'{"a":'.repeat(5000)}1${'}'.repeat(5000)}`));
    expect(deepObject.some((x) => x.field === 'a')).toBe(true);
    const deep = `{"v":1,"name":"x","entries":[{"id":"a","text":"echo","why":${'['.repeat(3000)}${']'.repeat(3000)}}]}`;
    const e = errorsOf(parse(deep));
    expect(e.some((x) => x.field === 'why' && x.entry === 'a')).toBe(true);
  });

  it('requires v to be exactly the number 1 and says what an unknown version means', () => {
    expect(firstMessage(JSON.stringify({ name: 'x', entries: [entry()] }))).toMatch(/field v/);
    expect(firstMessage(JSON.stringify({ v: '1', name: 'x', entries: [entry()] }))).toMatch(/field v/);
    const two = errorsOf(parse(JSON.stringify({ v: 2, name: 'x', entries: [entry()] })));
    expect(two[0]?.field).toBe('v');
    expect(two[0]?.fix).toMatch(/machine cli update|version 1/);
  });

  it('refuses an unknown key at every level, naming the key and the path', () => {
    const top = errorsOf(parse(doc([entry()], { extra: 1 })));
    expect(top[0]).toMatchObject({ field: 'extra' });
    expect(top[0]?.message).toMatch(/unknown key "extra"/);
    const inEntry = errorsOf(parse(doc([entry({ shel: 'sh' })])));
    expect(inEntry[0]).toMatchObject({ entry: 'flow-status', field: 'shel' });
    const inStdin = errorsOf(parse(doc([entry({ stdin: { format: 'text', chars: ['letters'], maxx: '1k' } })])));
    expect(inStdin[0]).toMatchObject({ entry: 'flow-status', field: 'stdin.maxx' });
  });

  it.each(['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty'])('refuses the key "%s" as an unknown key, at every level, and pollutes nothing', (key) => {
    const at = (where: 'top' | 'entry' | 'stdin'): string => {
      const raw = (body: string): string => body;
      if (where === 'top') {
        return raw(`{"v":1,"name":"x","entries":[{"id":"a","text":"echo"}],${JSON.stringify(key)}:{"polluted":true}}`);
      }
      if (where === 'entry') {
        return raw(`{"v":1,"name":"x","entries":[{"id":"a","text":"echo",${JSON.stringify(key)}:{"polluted":true}}]}`);
      }
      return raw(`{"v":1,"name":"x","entries":[{"id":"a","text":"echo","stdin":{"format":"text","chars":["letters"],${JSON.stringify(key)}:1}}]}`);
    };
    for (const where of ['top', 'entry', 'stdin'] as const) {
      const e = errorsOf(parse(at(where)));
      expect(e.some((x) => x.message.includes(`unknown key "${key}"`)), `${where}: ${JSON.stringify(e)}`).toBe(true);
    }
    const empty: Record<string, unknown> = {};
    expect(empty['polluted']).toBeUndefined();
  });

  it('refuses a duplicate key (JSON.parse would silently keep the last one), at every level', () => {
    const top = errorsOf(parse('{"v":1,"name":"x","name":"y","entries":[{"id":"a","text":"echo"}]}'));
    expect(top[0]?.message).toMatch(/key "name" is written twice/);
    expect(top[0]?.fix).toMatch(/once/);
    const inEntry = errorsOf(parse('{"v":1,"name":"x","entries":[{"id":"a","text":"echo","text":"rm"}]}'));
    expect(inEntry[0]?.message).toMatch(/key "text" is written twice/);
    // escapes do not hide it: "t\u0065xt" is "text"
    const escaped = errorsOf(parse('{"v":1,"name":"x","entries":[{"id":"a","text":"echo","t\\u0065xt":"rm"}]}'));
    expect(escaped[0]?.message).toMatch(/key "text" is written twice/);
  });

  it('does not take a key-like text for a duplicate key, nor the same key in two objects', () => {
    const m = valid('{"v":1,"name":"x","entries":[{"id":"a","text":"echo","why":"\\"id\\":\\"b\\", \\"id\\":1"},{"id":"b","text":"echo b"}]}');
    expect(m.entries.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('accepts one to 50 entries only (0, 51, not an array)', () => {
    expect(errorsOf(parse(doc([])))[0]).toMatchObject({ field: 'entries' });
    const fiftyOne = Array.from({ length: 51 }, (_, i) => ({ id: `e-${i}`, text: `flow run ${i}-x` }));
    const e = errorsOf(parse(doc(fiftyOne)));
    expect(e).toHaveLength(1);
    expect(e[0]?.message).toContain('51');
    expect(e[0]?.fix).toMatch(/50|two manifests|split/);
    expect(errorsOf(parse(doc({ length: 1 })))[0]).toMatchObject({ field: 'entries' });
    expect(errorsOf(parse(doc('flow')))[0]).toMatchObject({ field: 'entries' });
  });

  it('refuses an entry that is not an object', () => {
    const e = errorsOf(parse(doc(['flow status', 3, null, []])));
    expect(e).toHaveLength(4);
    expect(e[0]).toMatchObject({ field: 'entries[1]' });
  });
});

describe('parseManifest: display fields (name, tool, id, why)', () => {
  it.each([
    ['name missing', { name: undefined }, 'name'],
    ['name empty', { name: '' }, 'name'],
    ['name only spaces', { name: '   ' }, 'name'],
    ['name 61 characters', { name: 'n'.repeat(61) }, 'name'],
    ['name with an accent', { name: 'caf\u00e9' }, 'name'],
    ['name with a line break', { name: 'a\nb' }, 'name'],
    ['name with a control character', { name: 'a\u0007b' }, 'name'],
    ['name with a right to left override', { name: 'abc\u202edef' }, 'name'],
    ['name not a string', { name: 5 }, 'name'],
    ['tool empty', { tool: '' }, 'tool'],
    ['tool 61 characters', { tool: 't'.repeat(61) }, 'tool'],
    ['tool with a zero width space', { tool: 'task\u200b' }, 'tool'],
  ])('%s', (_label, over, field) => {
    const e = errorsOf(parse(JSON.stringify({ v: 1, name: 'ok', entries: [entry()], ...over })));
    expect(e[0]?.field).toBe(field);
    expect(e[0]?.fix.length).toBeGreaterThan(5);
  });

  it('accepts a name of 60 characters and an absent tool', () => {
    const m = valid(doc([entry()], { name: 'n'.repeat(60) }));
    expect(m.name).toHaveLength(60);
    expect(m.tool).toBeUndefined();
  });

  it.each([
    ['empty', ''],
    ['uppercase', 'Flow-Status'],
    ['41 characters', 'a'.repeat(41)],
    ['a space', 'flow status'],
    ['an underscore', 'flow_status'],
    ['a dot', 'flow.status'],
    ['unicode', 'fl\u00f6w'],
    ['a number', 7],
    ['null', null],
  ])('refuses an id with %s', (_label, id) => {
    const e = errorsOf(parse(doc([{ id, text: 'echo' }])));
    expect(e[0]).toMatchObject({ field: 'id' });
    expect(e[0]?.fix).toMatch(/a-z0-9-|lower-case/);
  });

  it('refuses a missing id', () => {
    expect(errorsOf(parse(doc([{ text: 'echo' }])))[0]).toMatchObject({ field: 'id', entry: '#1' });
  });

  it('accepts an id of 40 characters', () => {
    expect(valid(doc([entry({ id: 'a'.repeat(40) })])).entries[0]?.id).toHaveLength(40);
  });

  it.each([
    ['empty', ''],
    ['201 characters', 'w'.repeat(201)],
    ['an accent', 'caf\u00e9'],
    ['a line break', 'a\nb'],
    ['a tab', 'a\tb'],
    ['not a string', 4],
  ])('refuses a why that is %s', (_label, why) => {
    const e = errorsOf(parse(doc([entry({ why })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'why' });
  });

  it('accepts a why of 200 characters', () => {
    expect(valid(doc([entry({ why: 'w'.repeat(200) })])).entries[0]?.why).toHaveLength(200);
  });

  it('refuses two entries with the same id and names both', () => {
    const e = errorsOf(parse(doc([entry(), entry({ text: 'flow list' })])));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'id' });
    expect(e[0]?.message).toMatch(/entries 1 and 2/);
    expect(e[0]?.fix).toMatch(/unique/);
  });
});

describe('parseManifest: the text (what would be signed)', () => {
  it('refuses a text of 513 characters with the fix of the spec', () => {
    const text = `echo ${'a'.repeat(MANIFEST_MAX_TEXT - 4)}`;
    expect(text).toHaveLength(513);
    const e = errorsOf(parse(doc([entry({ text })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'text' });
    expect(e[0]?.message).toContain('513');
    expect(e[0]?.fix).toContain('allow the exact command from the Allow page');
  });

  it('refuses a huge text without trying to parse it (within the 64 KiB)', () => {
    const e = errorsOf(parse(doc([entry({ text: 'a'.repeat(60000) })])));
    expect(e[0]).toMatchObject({ field: 'text' });
    expect(e[0]?.message).toContain('60000');
  });

  it.each([
    ['empty', ''],
    ['not a string', 5],
    ['null', null],
    ['a line break', 'echo a\nrm -rf x'],
    ['a carriage return', 'echo a\rb'],
    ['a tab', 'echo\ta'],
    ['NUL', 'echo a\u0000b'],
    ['DEL', 'echo a\u007fb'],
    ['an escape sequence', 'echo \u001b[31m'],
    ['an accent', 'echo caf\u00e9'],
    ['a zero width space', 'echo\u200bstatus'],
    ['a right to left override', 'echo \u202egpj.exe'],
    ['a full width letter', 'echo \uff41'],
    ['a non breaking space', 'echo\u00a0status'],
    ['a lone surrogate', 'echo \ud800'],
  ])('refuses a text with %s', (_label, text) => {
    const e = errorsOf(parse(doc([entry({ text })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'text' });
    expect(e[0]?.fix.length).toBeGreaterThan(5);
  });

  it('refuses a missing text', () => {
    expect(errorsOf(parse(doc([{ id: 'a' }])))[0]).toMatchObject({ entry: 'a', field: 'text' });
  });

  it('accepts a typed text and marks it typed', () => {
    const m = valid(doc([entry({ text: 'flow show <flowId:name> --json' })]));
    expect(m.entries[0]?.kind).toBe('typed');
  });

  it.each([
    ['<t:text>', 'flow show <t:text>', /unknown type "text"/, /free text is never a type/],
    ['<x:string>', 'flow show <x:string>', /unknown type "string"/, /free text is never a type/],
    ['an unknown type', 'flow show <x:bogus(3)>', /unknown type/, /enum.*int.*duration.*name.*port.*hexid.*uuid/],
    ['the phase 2 type path', 'flow show <x:path>', /phase 2/, /not built yet/],
    ['the phase 2 type host', 'flow show <x:host>', /phase 2/, /not built yet/],
    ['the phase 2 type ref', 'flow show <x:ref>', /phase 2/, /not built yet/],
    ['an incomplete placeholder', 'flow show <x:int(1,5)', /not a complete placeholder/, /exact|label:type/],
    ['a placeholder for the program', '<p:name> show', /program/, /fixed word|exact/],
    ['a lone type without a placeholder name', 'flow show <name>', /label and a type/, /label:type/],
    ['a value glued after a placeholder', 'flow set <k:name>=1', /placeholder/, /label:type|exact/],
  ])('refuses %s with the token and the fix', (_label, text, cause, fix) => {
    const e = errorsOf(parse(doc([entry({ text })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'text' });
    expect(e[0]?.message).toMatch(cause);
    expect(e[0]?.fix).toMatch(fix);
  });

  it('refuses a typed text on ps with an @ in a fixed word, like the Allow does', () => {
    const e = errorsOf(parse(doc([entry({ text: 'flow @x <id:int(1,5)>', shell: 'ps' })])));
    expect(e[0]).toMatchObject({ field: 'text' });
    expect(e[0]?.message).toMatch(/@/);
  });

  it('accepts an @ in a fixed word of a typed text on sh', () => {
    valid(doc([entry({ text: 'flow @x <id:int(1,5)>', shell: 'sh' })]));
  });

  it('refuses an exact text that no Allow could hold (the same check as machine run, decision 123)', () => {
    const e = errorsOf(parse(doc([entry({ text: 'echo <C:\\a>b <x:y' })])));
    expect(e[0]).toMatchObject({ field: 'text' });
  });

  it('accepts an exact text with shell syntax (decision 121: the Allow flags it, the grammar accepts it)', () => {
    valid(doc([entry({ text: 'flow status 2>&1 | tail -n 5' })]));
  });

  it('refuses two entries with the same (shell, text) and names both ids', () => {
    const e = errorsOf(parse(doc([entry({ id: 'one' }), entry({ id: 'two' })])));
    expect(e).toHaveLength(1);
    expect(e[0]?.message).toMatch(/"one" and "two"/);
    expect(e[0]?.entry).toBe('two');
    expect(e[0]?.fix).toMatch(/remove one/);
  });

  it('the same text under another shell is another entry', () => {
    expect(valid(doc([entry({ id: 'one', shell: 'sh' }), entry({ id: 'two', shell: 'bash' })])).entries).toHaveLength(2);
  });

  it('two typed texts that differ only by their labels are the same entry', () => {
    const e = errorsOf(parse(doc([entry({ id: 'one', text: 'flow show <a:name>' }), entry({ id: 'two', text: 'flow show <b:name>' })])));
    expect(e[0]?.message).toMatch(/"one" and "two"/);
  });

  it('an entry resolved to the same shell by default and by name is one entry', () => {
    const e = errorsOf(parse(doc([entry({ id: 'one' }), entry({ id: 'two', shell: 'sh' })])));
    expect(e[0]?.message).toMatch(/"one" and "two"/);
  });

  it('does not change the entries when only the display fields change', () => {
    const a = valid(doc([entry({ id: 'a', why: 'one' })], { name: 'first' }));
    const b = valid(doc([entry({ id: 'zzz', why: 'two' })], { name: 'second', tool: 'x' }));
    expect(a.entries.map((e) => [e.shell, e.text])).toEqual(b.entries.map((e) => [e.shell, e.text]));
  });
});

describe('parseManifest: shell', () => {
  it.each([['zsh'], ['SH'], [''], [5], [null]])('refuses the shell %j', (shell) => {
    const e = errorsOf(parse(doc([entry({ shell })])));
    expect(e[0]).toMatchObject({ field: 'shell' });
    expect(e[0]?.fix).toMatch(/cmd.*ps.*bash.*sh|one of/);
  });
});

describe('parseManifest: lifetime hints (times | for)', () => {
  // The JSON literal is written by hand: JSON.stringify would turn -0 into 0 and 1e400 into null.
  it.each([
    ['zero', '0'],
    ['negative', '-1'],
    ['negative zero', '-0'],
    ['not an integer', '1.5'],
    ['above the maximum', '10001'],
    ['a text', '"5"'],
    ['null', 'null'],
    ['true', 'true'],
    ['an array', '[3]'],
    ['a huge number (infinite once read)', '1e400'],
    ['an unsafe integer', '1152921504606846976'],
  ])('refuses times that is %s', (_label, literal) => {
    const json = `{"v":1,"name":"x","entries":[{"id":"flow-status","text":"flow status","times":${literal}}]}`;
    const e = errorsOf(parse(json));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'times' });
    expect(e[0]?.message.length).toBeGreaterThan(10);
  });

  it('accepts times from 1 to 10000', () => {
    expect(valid(doc([entry({ times: 1 })])).entries[0]?.times).toBe(1);
    expect(valid(doc([entry({ times: 10000 })])).entries[0]?.times).toBe(10000);
    expect(valid(doc([entry()])).entries[0]?.times).toBeUndefined();
  });

  it.each([['permanent'], ['30d'], ['365d'], ['90m'], ['1s']])('accepts for %s', (value) => {
    expect(valid(doc([entry({ for: value })])).entries[0]?.for).toBe(value);
  });

  it.each([['366d'], ['0s'], ['abc'], [''], ['30'], ['-5m'], ['1.5h'], [30], [null], ['PERMANENT']])('refuses for %j', (value) => {
    const e = errorsOf(parse(doc([entry({ for: value })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'for' });
  });

  it('refuses times and for together, naming both', () => {
    const e = errorsOf(parse(doc([entry({ times: 3, for: '1h' })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'times' });
    expect(e[0]?.message).toMatch(/times and for/);
    expect(e[0]?.fix).toMatch(/one of/);
  });
});

describe('parseManifest: stdin (the rules of machine admin allow --stdin, reused)', () => {
  const stdin = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ format: 'text', chars: ['letters', 'digits'], ...over });

  it('accepts a declaration without max (the default 64 KiB) and canonicalises the order', () => {
    const m = valid(doc([entry({ stdin: stdin({ chars: ['digits', 'letters'] }) })]));
    expect(m.entries[0]?.stdin).toEqual({ format: 'text', maxBytes: 65536, chars: ['letters', 'digits'] });
  });

  it('accepts max as KiB or bytes up to 512k', () => {
    expect(valid(doc([entry({ stdin: stdin({ max: '512k' }) })])).entries[0]?.stdin?.maxBytes).toBe(524288);
    expect(valid(doc([entry({ stdin: stdin({ max: '1000' }) })])).entries[0]?.stdin?.maxBytes).toBe(1000);
  });

  it.each([['513k'], ['524289'], ['9999999'], ['0'], ['0k'], ['64K'], ['-1k'], ['1.5k'], ['64 k'], ['1e3'], ['']])('refuses max %j', (max) => {
    const e = errorsOf(parse(doc([entry({ stdin: stdin({ max }) })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'stdin.max' });
  });

  it('says the ceiling when max is above 512k (the message of the existing parser)', () => {
    const e = errorsOf(parse(doc([entry({ stdin: stdin({ max: '513k' }) })])));
    expect(e[0]?.message).toMatch(/above the protocol ceiling of 512k/);
    expect(e[0]?.message).not.toContain('--stdin-max');
    expect(e[0]?.fix).toMatch(/512k/);
  });

  it('refuses max given as a number (it is a text like "64k")', () => {
    const e = errorsOf(parse(doc([entry({ stdin: stdin({ max: 65536 }) })])));
    expect(e[0]).toMatchObject({ field: 'stdin.max' });
    expect(e[0]?.fix).toMatch(/"64k"/);
  });

  it.each([
    ['not an array', 'letters'],
    ['an empty array', []],
    ['a family that does not exist', ['letters', 'emoji']],
    ['a family written twice', ['letters', 'letters']],
    ['a union typed with a plus (injection through the flag syntax)', ['letters+digits']],
    ['an empty name', ['']],
    ['a name that is not a text', [1]],
    ['utf8-text with a narrower family', ['utf8-text', 'letters']],
    ['an upper case family', ['Letters']],
  ])('refuses chars that is %s', (_label, chars) => {
    const e = errorsOf(parse(doc([entry({ stdin: stdin({ chars }) })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'stdin.chars' });
    expect(e[0]?.message).not.toContain('--stdin-chars');
  });

  it('refuses a missing chars: no implicit set', () => {
    const e = errorsOf(parse(doc([entry({ stdin: { format: 'text' } })])));
    expect(e[0]).toMatchObject({ field: 'stdin.chars' });
  });

  it.each([['xml'], ['TEXT'], [''], [1]])('refuses format %j', (format) => {
    const e = errorsOf(parse(doc([entry({ stdin: stdin({ format }) })])));
    expect(e[0]).toMatchObject({ field: 'stdin.format' });
  });

  it('refuses the json family under the text format (same rule as the Allow)', () => {
    const e = errorsOf(parse(doc([entry({ stdin: stdin({ chars: ['letters', 'json'] }) })])));
    expect(e[0]).toMatchObject({ field: 'stdin.chars' });
    expect(e[0]?.message).toMatch(/json family/);
  });

  it('adds the json family for the json format, like the Allow', () => {
    const m = valid(doc([entry({ stdin: { format: 'json', chars: ['letters'] } })]));
    expect(m.entries[0]?.stdin?.chars).toEqual(['letters', 'json']);
  });

  it.each([[null], ['json'], [[]], [3]])('refuses a stdin that is %j', (value) => {
    const e = errorsOf(parse(doc([entry({ stdin: value })])));
    expect(e[0]).toMatchObject({ entry: 'flow-status', field: 'stdin' });
  });
});

describe('parseManifest: every error names the entry, the field, the cause and the fix', () => {
  it('has the four parts and prints them in one line', () => {
    const e = errorsOf(parse(doc([entry({ text: 'flow show <x:text>' })]))) as ManifestError[];
    const one = e[0] as ManifestError;
    expect(one.entry).toBe('flow-status');
    expect(one.index).toBe(1);
    expect(one.field).toBe('text');
    expect(one.message).toMatch(/unknown type "text"/);
    expect(one.fix).toMatch(/free text/);
    const line = formatManifestError(one);
    expect(line).toContain('entry "flow-status" (#1)');
    expect(line).toContain('field text');
    expect(line).toContain('unknown type');
    expect(line).toMatch(/fix: /i);
    // ASCII, one line, so a terminal and a log read it the same way
    expect(line).toMatch(/^[\x20-\x7e]+$/);
  });

  it('prints only printable ASCII even when the refused value held control characters (T-42)', () => {
    const line = firstMessage(doc([entry({ text: 'echo \u001b[31mred\u202e' })]));
    expect(line).toMatch(/^[\x20-\x7e]+$/);
  });

  it('collects the problems of several entries in one answer (the tool author fixes them in one pass)', () => {
    const e = errorsOf(parse(doc([entry({ id: 'one', text: '' }), entry({ id: 'two', times: 0 }), entry({ id: 'three', shell: 'zsh' })])));
    expect(e.map((x) => `${x.entry}:${x.field}`)).toEqual(['one:text', 'two:times', 'three:shell']);
  });

  it('never throws, whatever the input', () => {
    const inputs = ['{"v":1,"name":"x","entries":[{"id":"a","text":"echo","stdin":{"format":"text","chars":null}}]}', '{"v":1,"name":"x","entries":[null]}', '{"v":1,"name":"x","entries":{"0":{}}}', '\u0000', '{"v":1e999}', '{"__proto__":{"a":1}}'];
    for (const input of inputs) {
      expect(() => parse(input), input).not.toThrow();
    }
  });
});

describe('summarizeManifest', () => {
  const manifest = (entries: unknown[]): ReturnType<typeof valid> => valid(doc(entries, { tool: 'task 1' }));

  it('counts the entries and reports the lifetime hint and the stdin rule of each', () => {
    const s = summarizeManifest(
      manifest([
        { id: 'a', text: 'flow status', times: 50, why: 'list' },
        { id: 'b', text: 'flow show <flowId:name> --json', for: 'permanent' },
        { id: 'c', text: 'flow put', stdin: { format: 'json', chars: ['letters'], max: '8k' } },
      ]),
    );
    expect(s).toMatchObject({ name: 'task remote', tool: 'task 1', entries: 3, exact: 2, typed: 1, withStdin: 1 });
    expect(s.items[0]).toMatchObject({ index: 1, id: 'a', shell: 'sh', kind: 'exact', lifetime: '50 calls' });
    expect(s.items[1]).toMatchObject({ kind: 'typed', lifetime: 'permanent', flag: 'permanent (no limit)' });
    expect(s.items[2]?.stdin).toMatch(/json/);
    expect(s.items[2]?.stdin).toMatch(/8 KiB/);
    expect(s.items[2]?.lifetime).toBe('no hint');
  });

  it('flags a large number of calls and a long duration, as the caller ask does', () => {
    const s = summarizeManifest(manifest([{ id: 'a', text: 'flow status', times: 500 }, { id: 'b', text: 'flow list', for: '30d' }, { id: 'c', text: 'flow show', for: '2h' }]));
    expect(s.items[0]?.flag).toMatch(/large number of calls/);
    expect(s.items[1]?.flag).toMatch(/long duration/);
    expect(s.items[2]?.flag).toBeUndefined();
  });

  it('proposes the typed template for an exact entry that carries a changing value, never rewriting the entry', () => {
    const s = summarizeManifest(manifest([{ id: 'list', text: 'task list -p ab6b11a2' }]));
    expect(s.items[0]).toMatchObject({ kind: 'exact', text: 'task list -p ab6b11a2' });
    expect(s.items[0]?.suggestion).toEqual({ template: 'task list -p <p:hexid(8)>', source: 'volatile' });
    expect(s.suggestions).toBe(1);
  });

  it('proposes the read-only generic form when the table knows the command', () => {
    const s = summarizeManifest(manifest([{ id: 'unit', text: 'systemctl status foo' }]));
    expect(s.items[0]).toMatchObject({ kind: 'exact', text: 'systemctl status foo' });
    expect(s.items[0]?.suggestion?.source).toBe('read-only');
    expect(s.items[0]?.suggestion?.template).toContain('<unit:');
  });

  it('proposes nothing for a typed entry, nor for an exact entry with nothing that varies', () => {
    const s = summarizeManifest(manifest([{ id: 'a', text: 'flow show <flowId:name> --json' }, { id: 'b', text: 'flow status' }]));
    expect(s.items[0]?.suggestion).toBeUndefined();
    expect(s.items[1]?.suggestion).toBeUndefined();
    expect(s.suggestions).toBe(0);
  });

  it('prints a short ASCII text with the counts, one line per entry and the hint', () => {
    const text = formatManifestSummary(summarizeManifest(manifest([{ id: 'list', text: 'task list -p ab6b11a2', times: 3 }, { id: 'show', text: 'flow show <flowId:name>' }])));
    expect(text).toMatch(/task remote/);
    expect(text).toMatch(/2 entries \(1 exact, 1 typed\)/);
    expect(text).toMatch(/1\. list \[sh\] task list -p ab6b11a2/);
    expect(text).toContain('3 calls');
    expect(text).toContain('typed form: task list -p <p:hexid(8)>');
    expect(text).toContain('a manifest grants nothing');
    expect(text).toMatch(/^[\x20-\x7e\n]+$/);
  });

  it('says "1 entry" in the singular', () => {
    expect(formatManifestSummary(summarizeManifest(manifest([{ id: 'a', text: 'flow status' }])))).toMatch(/1 entry \(1 exact, 0 typed\)/);
  });
});

// Command aliases in a manifest (#374): see manifestAliases.test.ts. A glued or reserved form is still refused, with the rule and the fix.
describe('parseManifest: a glued or reserved alias form is refused', () => {
  it.each(['flow a<@x>', '<@x:int> a'])('refuses %j with the rule and the fix', (text) => {
    const message = firstMessage(doc([entry({ text })]));
    expect(message).toMatch(/whole|reserved/);
    expect(message).toContain('Fix:');
  });
});
