import { describe, expect, it } from 'vitest';
import type { InputDeclaration } from './inputDeclaration.js';
import { fieldRules, type InputField } from './inputFields.js';
import { layoutRequests, REQUESTS_WIDTH, type RequestsLayoutInput } from './requestsLayout.js';

const NOW = 1_800_000_000;
const PEER = '11111111-1111-4111-8111-111111111111';
const FIELDS: InputField[] = [
  { key: 'id', type: { kind: 'uuid' } },
  { key: 'status', type: { kind: 'enum', values: ['todo', 'done'] } },
  { key: 'tasks', type: { kind: 'list', max: 5, fields: [{ key: 'title', type: { kind: 'text', max: 20 } }] } },
  { key: 'order', type: { kind: 'int', min: 0, max: 9 }, optional: true },
  { key: 'note', type: { kind: 'text', max: 9 }, optional: true },
];
const decl: InputDeclaration = { format: 'json', maxBytes: 4096, chars: ['letters', 'json'], fields: FIELDS };
const input = (over: Partial<RequestsLayoutInput>): RequestsLayoutInput => ({
  machine: { name: 'thinkcentre', policyMode: 'admin' }, remote: false, adminKeyHere: true, now: NOW, waiting: [], pending: [], pendingTotal: 0, allowedNow: 0, logPresent: true, full: false, age: () => 'now', ...over,
});
const waiting = { id: 'abcdef11-3456-4789-8abc-def012345678', peer: PEER, shell: 'sh', command: 'tool put', since: NOW, deadline: NOW + 60, input: { bytes: 2, sha256: 'a'.repeat(64) }, inputDecl: decl };
const refused = { peer: PEER, shell: 'sh', command: 'tool put', count: 1, firstSeen: NOW, lastSeen: NOW, reason: 'not-listed', inputDecl: decl };

describe('the field list of a declaration', () => {
  it('is one rule per field, the fields of a list after it', () => {
    expect(fieldRules(FIELDS).map((f) => f.text)).toEqual(['id: uuid', 'status: todo | done', 'tasks: list <=5', 'tasks[].title: text <=20', 'order?: int 0..9', 'note?: text <=9']);
  });
});

describe('machine requests: field lists', () => {
  it.each([
    ['a waiting request', { waiting: [waiting] }, 'allowed fields of abcdef11:'],
    ['a refused request', { pending: [refused], pendingTotal: 1 }, 'allowed fields of "tool put":'],
  ] as const)('%s: 4 fields and the count of the rest', (_name, over, title) => {
    const lines = layoutRequests(input(over as unknown as Partial<RequestsLayoutInput>));
    const at = lines.findIndex((l) => l.trim() === title);
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1, at + 6).map((l) => l.trim())).toEqual(['id: uuid', 'status: todo | done', 'tasks: list <=5', 'tasks[].title: text <=20', '+2 more fields (--full)']);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(REQUESTS_WIDTH);
  });

  it('--full lists every field', () => {
    const text = layoutRequests(input({ waiting: [waiting as never], full: true })).join('\n');
    expect(text).toContain('note?: text <=9');
    expect(text).not.toContain('more fields');
  });
});
