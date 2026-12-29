import { describe, expect, it } from 'vitest';
import { isRecord } from './isRecord.js';
import { allowSetDigest, manifestOfWire, manifestToWire } from './allowSet.js';
import type { CommandAlias } from './commandAlias.js';
import { formatManifestSummary, parseManifest, summarizeManifest, type Manifest } from './manifest.js';

// #388: a manifest v1 may PROPOSE command alias definitions (`aliases: [{name, text}]`). A proposal grants nothing: it is display data until an admin signs a
// policy body that carries it (command-aliases.md section 7). The names and texts are checked by the very functions of the policy (commandAlias.ts).

const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const SBX = '/usr/bin/sbx';
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'flow-status', shell: 'sh', text: '<@flow> status', ...over });
const doc = (entries: unknown[], aliases?: unknown): string => JSON.stringify({ v: 1, name: 'flow remote', ...(aliases === undefined ? {} : { aliases }), entries });
const proposal = [
  { name: 'sbx', text: SBX },
  { name: 'flow', text: FLOW },
];
function manifestOf(entries: unknown[], aliases?: unknown, table?: readonly CommandAlias[]): Manifest {
  const r = parseManifest(doc(entries, aliases), 'sh', table);
  if (!r.ok) {
    throw new Error(r.errors.map((problem) => `${problem.field}: ${problem.message}`).join(' | '));
  }
  return r.manifest;
}
const refusal = (json: string, table?: readonly CommandAlias[]): string => {
  const r = parseManifest(json, 'sh', table);
  if (r.ok) {
    throw new Error('expected a refusal');
  }
  return r.errors.map((problem) => `${problem.field}: ${problem.message} FIX ${problem.fix}`).join(' | ');
};

describe('manifest aliases: shape', () => {
  it('keeps the definitions sorted by name, text byte for byte', () => {
    const m = manifestOf([entry()], proposal);
    expect(m.aliases).toEqual([
      { name: 'flow', text: FLOW },
      { name: 'sbx', text: SBX },
    ]);
  });

  it('a manifest without the key has no aliases field at all', () => {
    expect('aliases' in manifestOf([entry({ text: 'flow status' })])).toBe(false);
  });

  it.each([
    ['an unknown subkey', [{ name: 'flow', text: FLOW, extra: 1 }], /unknown key "extra"/],
    ['not an array', { name: 'flow', text: FLOW }, /aliases must be a list/],
    ['an empty list', [], /omit/],
    ['an item that is not an object', ['flow'], /\{ name, text \}/],
    ['a bad name', [{ name: 'Flow', text: FLOW }], /name/],
    ['a text without text', [{ name: 'flow' }], /text/],
    ['an alias in an alias text', [{ name: 'flow', text: '<@sbx> x' }], /<@/],
    ['a placeholder shape in a text', [{ name: 'flow', text: 'flow show <id:name>' }], /placeholder/],
    ['two spaces in a text', [{ name: 'flow', text: 'a  b' }], /space/],
    ['a duplicate name', [{ name: 'flow', text: 'a' }, { name: 'flow', text: 'b' }], /duplicate alias <@flow>/],
  ])('refuses %s', (_label, aliases, pattern) => {
    expect(refusal(doc([entry({ text: 'flow status' })], aliases))).toMatch(pattern);
  });

  it('refuses more than 32 definitions with the limit named', () => {
    const many = Array.from({ length: 33 }, (_, i) => ({ name: `a${String(i).padStart(2, '0')}`, text: 'x' }));
    expect(refusal(doc([entry({ text: 'flow status' })], many))).toMatch(/limit is 32/);
  });

  it('accepts exactly 32', () => {
    const many = Array.from({ length: 32 }, (_, i) => ({ name: `a${String(i).padStart(2, '0')}`, text: 'x' }));
    expect(manifestOf([entry({ text: 'flow status' })], many).aliases).toHaveLength(32);
  });

  it('the key written twice is refused by the duplicate-key rule of the document', () => {
    const twice = '{"v":1,"name":"n","aliases":[{"name":"a","text":"x"}],"aliases":[],"entries":[{"id":"a","shell":"sh","text":"a x"}]}';
    expect(refusal(twice)).toMatch(/written twice/);
  });
});

describe('manifest aliases: entries that use a definition of the manifest', () => {
  it('offline (no table) the entry is expanded by the manifest definition and says who defines it', () => {
    const m = manifestOf([entry(), entry({ id: 'show', text: '<@flow> show <id:name>' })], proposal);
    expect(m.entries.map((e) => e.expanded)).toEqual([`${FLOW} status`, `${FLOW} show <id:name>`]);
    expect(m.entries.map((e) => e.kind)).toEqual(['exact', 'typed']);
    expect(m.entries[0]?.aliases).toEqual(['flow']);
    expect(m.entries[0]?.byManifest).toEqual(['flow']);
    // the text stays in alias form: it is what is signed
    expect(m.entries[0]?.text).toBe('<@flow> status');
  });

  it('an alias that is neither defined by the manifest nor in the table stays unexpanded offline, and unknown with a table', () => {
    const m = manifestOf([entry({ text: '<@other> status' })], proposal);
    expect(m.entries[0]?.expanded).toBeUndefined();
    expect(m.entries[0]?.byManifest).toBeUndefined();
    expect(refusal(doc([entry({ text: '<@other> status' })], proposal), [])).toMatch(/unknown command alias <@other>/);
  });

  it('an unknown alias fix also names the way to define it in the manifest', () => {
    expect(refusal(doc([entry({ text: '<@other> status' })]), [])).toMatch(/aliases/);
  });

  it('with the table of the target, a definition for a NEW name is used (entry expanded with table + manifest)', () => {
    const m = manifestOf([entry({ text: '<@flow> status <@sbx>' })], [{ name: 'flow', text: FLOW }], [{ name: 'sbx', text: SBX }]);
    expect(m.entries[0]?.expanded).toBe(`${FLOW} status ${SBX}`);
    expect(m.entries[0]?.byManifest).toEqual(['flow']);
  });

  it('two entries that stand for the same line through a proposed alias are the same entry', () => {
    expect(refusal(doc([entry({ text: '<@flow> status' }), entry({ id: 'b', text: `${FLOW} status` })], proposal))).toMatch(/same entry/);
  });
});

describe('manifest aliases: against the table of the target', () => {
  it('a definition of an existing name with ANOTHER text is refused with the fix', () => {
    const message = refusal(doc([entry({ text: 'flow status' })], [{ name: 'flow', text: '/new/flow' }]), [{ name: 'flow', text: FLOW }]);
    expect(message).toMatch(/<@flow>/);
    expect(message).toMatch(/machine admin cmd-alias set/);
    expect(message).toMatch(/widen/);
  });

  it('the same text is a no-op, accepted', () => {
    const m = manifestOf([entry()], [{ name: 'flow', text: FLOW }], [{ name: 'flow', text: FLOW }]);
    expect(m.entries[0]?.expanded).toBe(`${FLOW} status`);
    expect(m.aliases).toEqual([{ name: 'flow', text: FLOW }]);
  });
});

describe('manifest aliases: wire, digest', () => {
  it('survives the wire form and the strict reader of the target', () => {
    const m = manifestOf([entry()], proposal);
    const wire = manifestToWire(m) as { aliases?: unknown };
    expect(wire.aliases).toEqual([
      { name: 'flow', text: FLOW },
      { name: 'sbx', text: SBX },
    ]);
    const back = manifestOfWire(wire);
    expect(back.ok && back.manifest.aliases).toEqual(m.aliases);
  });

  it('is part of the digest: another text is another set, the same set in another order is the same digest, no aliases keeps the old digest', () => {
    const base = manifestOf([entry()], proposal);
    const swapped = manifestOf([entry()], [...proposal].reverse());
    const changed = manifestOf([entry()], [{ name: 'flow', text: `${FLOW} --x` }, { name: 'sbx', text: SBX }]);
    const fewer = manifestOf([entry()], [{ name: 'flow', text: FLOW }]);
    expect(allowSetDigest(swapped)).toBe(allowSetDigest(base));
    expect(allowSetDigest(changed)).not.toBe(allowSetDigest(base));
    expect(allowSetDigest(fewer)).not.toBe(allowSetDigest(base));
    const none = manifestOf([entry({ text: 'flow status' })]);
    const wire = manifestToWire(none);
    if (!isRecord(wire)) {
      throw new Error('manifestToWire did not answer an object');
    }
    expect('aliases' in wire).toBe(false);
  });
});

describe('manifest aliases: summary and --check text', () => {
  it('lists every definition in full and the entry says it is defined by this manifest', () => {
    const s = summarizeManifest(manifestOf([entry()], proposal));
    expect(s.aliases).toEqual([
      { name: 'flow', text: FLOW },
      { name: 'sbx', text: SBX },
    ]);
    expect(s.items[0]?.byManifest).toEqual(['flow']);
    const text = formatManifestSummary(s);
    expect(text).toContain(`<@flow> = ${JSON.stringify(FLOW)}`);
    expect(text).toContain(`<@sbx> = ${JSON.stringify(SBX)}`);
    expect(text).toContain('expands to:');
    expect(text).toContain('<@flow> defined by this manifest');
    expect(text).toContain('proposed');
    // not an instruction to run the definition: nothing is defined before an admin signs
    expect(text).toMatch(/nothing was signed/);
  });

  it('an unused definition is said to be used by no entry', () => {
    const text = formatManifestSummary(summarizeManifest(manifestOf([entry({ text: 'flow status' })], proposal)));
    expect(text).toMatch(/<@sbx> .*used by no entry/);
  });
});
