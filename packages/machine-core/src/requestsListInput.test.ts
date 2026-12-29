import { describe, expect, it } from 'vitest';
import { buildRequestsListAnswer, parseRequestsListAnswer } from './requestsList.js';
import type { WaitingRequest } from './requests.js';
import { parseJsonObject } from './isRecord.js';

// A held request that carries a caller-declared stdin (stdin-input.md, D-stdin-caller-declared): the admin machine reads the held list of a peer
// through `requests-list`; the declaration must survive that parse, otherwise the Allow of the page writes an entry that declares no input and the
// run ends `input-not-allowed` (report of queue-owner, 2026-12-05, thinkcentre).

const PEER = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const TARGET = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const ID = 'a1b2c3d4-0000-4000-8000-000000000000';
const NOW = 1_800_000_000;
const SHA = '4bf48a3727db0ecd342ba1fbfe17331e958a4a0cbee43b9b749a5edef916c1be';

const held: WaitingRequest = {
  id: '00000001-0000-4000-8000-000000000000',
  peer: PEER,
  peerName: 'laptop',
  shell: 'sh',
  command: 'queue push remote.probe --stdin --cli-foreground',
  since: NOW - 5,
  deadline: NOW + 595,
  input: { bytes: 12, sha256: SHA },
  inputDecl: { format: 'json', maxBytes: 65536, chars: ['json', 'utf8-text'] },
};
const wire = (w: unknown) => {
  const answer = buildRequestsListAnswer({ id: ID, machine: { uuid: TARGET, name: 'target' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 0, allowedNow: 0, waiting: [], pending: [] }, 1_048_576);
  return parseJsonObject(JSON.stringify({ ...answer, waiting: [w] }), 'the parsed JSON');
};

describe('parseRequestsListAnswer keeps the stdin declaration of a held request', () => {
  it('reads input (size and hash) and inputDecl', () => {
    const r = parseRequestsListAnswer(wire(held), ID);
    expect(r.ok && r.answer.waiting[0]?.inputDecl).toEqual(held.inputDecl);
    expect(r.ok && r.answer.waiting[0]?.input).toEqual(held.input);
  });
  it('a held request without input stays without both', () => {
    const { input: _i, inputDecl: _d, ...plain } = held;
    const r = parseRequestsListAnswer(wire(plain), ID);
    expect(r.ok && r.answer.waiting[0]).not.toHaveProperty('inputDecl');
  });
  it('refuses loudly a declaration that is not valid (an incompatible peer), never drops it', () => {
    const r = parseRequestsListAnswer(wire({ ...held, inputDecl: { format: 'json', maxBytes: 5, chars: ['nope'] } }), ID);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.message).toMatch(/stdin declaration of a held request/);
  });
});

// A refused (never held) request keeps the stdin declaration of the caller in the pending group of the answer (MACH-146). Optional key: an older admin machine
// builds new group objects and drops it (the Allow then signs no declaration, as before); an older target never sends it.
describe('the pending groups of the requests-list answer carry the stdin declaration', () => {
  const decl = { format: 'json' as const, maxBytes: 65536, chars: ['json', 'utf8-text'] };
  const group = { peer: PEER, peerName: 'laptop', shell: 'sh', command: 'task serve -p ab6b11a2 --stdio', count: 105, firstSeen: NOW - 100, lastSeen: NOW - 1, reason: 'not-listed' };
  const wirePending = (g: unknown) => {
    const answer = buildRequestsListAnswer({ id: ID, machine: { uuid: TARGET, name: 'target' }, policyMode: 'admin', now: NOW, chain: { ok: true }, pendingTotal: 1, allowedNow: 0, waiting: [], pending: [g as never] }, 1_048_576);
    return parseJsonObject(JSON.stringify(answer), 'the parsed JSON');
  };
  it('reads inputDecl of a group', () => {
    const r = parseRequestsListAnswer(wirePending({ ...group, inputDecl: decl }), ID);
    expect(r.ok && r.answer.pending[0]?.inputDecl).toEqual(decl);
  });
  it('a group without it stays without it (an older target)', () => {
    const r = parseRequestsListAnswer(wirePending(group), ID);
    expect(r.ok && r.answer.pending[0]).not.toHaveProperty('inputDecl');
  });
  it('refuses loudly a declaration that is not valid, never drops it', () => {
    const r = parseRequestsListAnswer(wirePending({ ...group, inputDecl: { format: 'json', maxBytes: 5, chars: ['nope'] } }), ID);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.message).toMatch(/stdin declaration of a refused request/);
  });
});
