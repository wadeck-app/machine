import { describe, expect, it } from 'vitest';
import { allowSetDigest, manifestToWire } from './allowSet.js';
import type { InputDeclaration } from './inputDeclaration.js';
import { formatManifestError, parseManifest, type Manifest } from './manifest.js';
import type { PolicyBody } from './policy.js';
import { nextPolicyBody } from './policyEdit.js';
import { newRequest } from './request.js';
import { allowCommand } from './requests.js';
import { declarationFlags } from './stdinInput.js';

// The closed field list (MACH-333) declared by a manifest: it must reach the signed entry unchanged, and a path that cannot carry it must say so.
const FIELDS = [
  { key: 'id', type: { kind: 'uuid' } },
  { key: 'note', type: { kind: 'text', max: 100 }, optional: true },
];
const stdin = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ format: 'json', chars: ['letters', 'digits'], fields: FIELDS, ...over });
const doc = (input: unknown): string => JSON.stringify({ v: 1, name: 'tool', entries: [{ id: 'put', text: 'tool put', stdin: input }] });
const valid = (input: unknown): Manifest => {
  const r = parseManifest(doc(input), 'sh');
  if (!r.ok) {
    throw new Error(r.errors.map(formatManifestError).join(' | '));
  }
  return r.manifest;
};
const refusal = (input: unknown): string => {
  const r = parseManifest(doc(input), 'sh');
  return r.ok ? 'ACCEPTED' : r.errors.map(formatManifestError).join(' | ');
};
const strict = (): InputDeclaration => valid(stdin()).entries[0]?.stdin as InputDeclaration;

describe('manifest: stdin.fields', () => {
  it('is kept in the declaration', () => {
    expect(strict().fields).toEqual(FIELDS);
  });

  it('says what it got for a stdin that is not an object', () => {
    expect(refusal('json')).toContain('max, fields}, got "json"');
  });

  it('is refused with the field named when the list is wrong or the format is text', () => {
    expect(refusal(stdin({ fields: [{ key: 'id', type: { kind: 'nope' } }] }))).toMatch(/field stdin\.fields: .*field id.*kind/);
    expect(refusal(stdin({ fields: [] }))).toMatch(/stdin\.fields: .*at least one field/);
    expect(refusal(stdin({ format: 'text' }))).toMatch(/stdin\.fields: .*format json/);
  });

  it('travels on the wire and changes the digest', () => {
    const manifest = valid(stdin());
    const back = parseManifest(JSON.stringify(manifestToWire(manifest)), 'sh');
    expect(back.ok && back.manifest.entries[0]?.stdin).toEqual(manifest.entries[0]?.stdin);
    const open = valid({ format: 'json', chars: ['letters', 'digits'] });
    expect(allowSetDigest(manifest)).not.toBe(allowSetDigest(open));
  });
});

describe('a path that cannot carry fields', () => {
  it('declarationFlags refuses', () => {
    expect(() => declarationFlags(strict())).toThrow(/field list/);
  });

  it('allowCommand gives no command and says why', () => {
    const text = allowCommand({ shell: 'sh', command: 'tool put', inputDecl: strict() }, { name: 'box', policyMode: 'admin' });
    expect(text).toMatch(/^none: .*field list/);
    expect(text).not.toContain('--stdin');
  });

  it('newRequest keeps the fields of a declaration', () => {
    const body = newRequest({ source: 'a', target: 'b', shell: 'sh', command: 'x', now: 1, input: { bytes: 1, sha256: 'c' }, inputDecl: strict() });
    expect(body.inputDecl?.fields).toEqual(FIELDS);
  });
});

describe('nextPolicyBody: an allow never drops the field list of the entry it replaces', () => {
  const ctx = { target: '11111111-1111-4111-8111-111111111111', adminKeyId: 'a'.repeat(32), now: 1_800_000_000 };
  const base = (): PolicyBody => {
    const edit = nextPolicyBody(undefined, ctx, { kind: 'allow', entry: { shell: 'sh', command: 'tool put', input: strict() } });
    if (!edit.changed) {
      throw new Error('not changed');
    }
    return edit.body;
  };
  const open: InputDeclaration = { format: 'json', maxBytes: 65536, chars: ['letters', 'json'] };

  it('refuses an open input over a strict one, renewal included', () => {
    for (const renew of [false, true]) {
      expect(() => nextPolicyBody(base(), ctx, { kind: 'allow', entry: { shell: 'sh', command: 'tool put', input: open }, renew })).toThrow(/field list.*--remove/);
    }
  });

  it('accepts no input at all (narrower)', () => {
    expect(nextPolicyBody(base(), ctx, { kind: 'allow', entry: { shell: 'sh', command: 'tool put' } }).changed).toBe(true);
  });
});
