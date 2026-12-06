import { describe, expect, it } from 'vitest';
import { appendAudit, GENESIS_HASH } from './audit.js';
import type { Json } from './canonical.js';
import { HoldTable } from './hold.js';
import { generateSigningKeyPair } from './keys.js';
import type { InputDeclaration } from './inputDeclaration.js';
import { newRequest, signRequest, verifyRequest, type RequestBody } from './request.js';
import { allowCommand, summarizeRequests, type WaitingRequest } from './requests.js';
import { layoutRequests, type RequestsLayoutInput } from './requestsLayout.js';
import { RUN_CODES, refusalDocument } from './runOutcome.js';
import { declarationCoverProblem, declarationFlags, inputDigest } from './stdinInput.js';

// D-stdin-caller-declared: the caller declares the input as a RULE when the command is not allowed yet; the held request and the suggested allow line come
// from that declaration, never from the payload. The declaration is untrusted input of the caller, validated by the target.

const SOURCE = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const TARGET = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const NOW = 1_800_000_000;
const decl = (over: Partial<InputDeclaration> = {}): InputDeclaration => ({ format: 'json', maxBytes: 64 * 1024, chars: ['letters', 'digits', 'space', 'json'], ...over });
const payload = new TextEncoder().encode('{"op":"get"}');

describe('declarationFlags: the admin allow flags, built from the declaration verbatim', () => {
  it('json with the default maximum adds no --stdin-max', () => {
    expect(declarationFlags(decl())).toBe('--stdin json --stdin-chars letters+digits+space+json');
  });
  it('a maximum other than the default is written in k', () => {
    expect(declarationFlags(decl({ maxBytes: 100 * 1024 }))).toBe('--stdin json --stdin-max 100k --stdin-chars letters+digits+space+json');
    expect(declarationFlags(decl({ format: 'text', maxBytes: 512 * 1024, chars: ['utf8-text'] }))).toBe('--stdin text --stdin-max 512k --stdin-chars utf8-text');
  });
  it('a maximum that is not a whole number of KiB is written in bytes', () => {
    expect(declarationFlags(decl({ format: 'text', maxBytes: 1000, chars: ['letters'] }))).toBe('--stdin text --stdin-max 1000 --stdin-chars letters');
  });
});

describe('declarationCoverProblem: the declaration of the caller must stay inside the entry', () => {
  const entry = decl({ maxBytes: 100 * 1024, chars: ['letters', 'digits', 'space', 'punct', 'json'] });
  it('an equal or narrower declaration is covered', () => {
    expect(declarationCoverProblem(entry, entry)).toBeUndefined();
    expect(declarationCoverProblem(entry, decl({ maxBytes: 1024, chars: ['letters', 'json'] }))).toBeUndefined();
  });
  it('another format is not covered', () => {
    expect(declarationCoverProblem(entry, decl({ format: 'text', chars: ['letters'] }))).toMatch(/format/);
  });
  it('a larger maximum is not covered, and the message names both sizes', () => {
    expect(declarationCoverProblem(entry, decl({ maxBytes: 200 * 1024 }))).toMatch(/200 KiB.*100 KiB/);
  });
  it('a family the entry does not allow is named', () => {
    expect(declarationCoverProblem(entry, decl({ chars: ['letters', 'json', 'pipe'].sort() as never }))).toMatch(/pipe/);
  });
  it('an entry with utf8-text covers every family, a declaration with utf8-text needs an entry with it', () => {
    const whole = decl({ format: 'text', chars: ['utf8-text'] });
    expect(declarationCoverProblem(whole, decl({ format: 'text', chars: ['letters', 'pipe'] }))).toBeUndefined();
    expect(declarationCoverProblem(entry, decl({ chars: ['json', 'utf8-text'] }))).toMatch(/utf8-text/);
  });
  it('never contains a payload (it has none): only names and sizes', () => {
    expect(declarationCoverProblem(entry, decl({ chars: ['letters', 'json', 'pipe'] }))).not.toMatch(/\{/);
  });
});

describe('the declaration travels in the signed body', () => {
  const sign = (extra: Record<string, unknown>) => {
    const source = generateSigningKeyPair();
    const body = { ...newRequest({ source: SOURCE, target: TARGET, shell: 'sh', command: 'task x', now: NOW, input: inputDigest(payload) }), ...extra } as unknown as RequestBody;
    return { source, signed: signRequest(body, source.privateKeyPkcs8) };
  };
  const ctx = (publicKey: string) => ({ sourcePublicKey: publicKey, selfUuid: TARGET, now: NOW + 1 });

  it('is a twelfth key at most (9 + ask + input + inputDecl), returned by verifyRequest', () => {
    const source = generateSigningKeyPair();
    const body = newRequest({ source: SOURCE, target: TARGET, shell: 'sh', command: 'task x', now: NOW, input: inputDigest(payload), inputDecl: decl() });
    expect(Object.keys(body)).toHaveLength(11);
    expect(verifyRequest(signRequest(body, source.privateKeyPkcs8), ctx(source.publicKey))).toMatchObject({ ok: true, body: { inputDecl: decl() } });
  });
  it('a request without a declaration keeps its keys (an older caller still reads)', () => {
    const body = newRequest({ source: SOURCE, target: TARGET, shell: 'sh', command: 'task x', now: NOW, input: inputDigest(payload) });
    expect(Object.keys(body)).toHaveLength(10);
  });
  it('a declaration edited after signing is a bad signature', () => {
    const { source, signed } = sign({ inputDecl: decl() });
    const edited = { ...signed, body: { ...signed.body, inputDecl: decl({ chars: ['utf8-text'], format: 'text' }) } };
    expect(verifyRequest(edited, ctx(source.publicKey))).toMatchObject({ ok: false, reason: 'bad-signature' });
  });
  it('a declaration without an input is malformed (nothing to declare)', () => {
    const source = generateSigningKeyPair();
    const body = { ...newRequest({ source: SOURCE, target: TARGET, shell: 'sh', command: 'task x', now: NOW }), inputDecl: decl() } as unknown as RequestBody;
    expect(verifyRequest(signRequest(body, source.privateKeyPkcs8), ctx(source.publicKey))).toMatchObject({ ok: false, reason: 'malformed' });
  });
  it.each([
    ['an unknown family', { format: 'json', maxBytes: 1024, chars: ['letters', 'json', 'nope'] }],
    ['a maximum above the ceiling', { ...decl(), maxBytes: 513 * 1024 }],
    ['a format json without the json family', { format: 'json', maxBytes: 1024, chars: ['letters'] }],
    ['a non canonical order', { format: 'json', maxBytes: 1024, chars: ['json', 'letters'] }],
    ['an unknown key', { ...decl(), extra: 1 }],
    ['utf8-text with a narrower family', { format: 'text', maxBytes: 1024, chars: ['letters', 'utf8-text'] }],
  ])('%s is refused after the signature with the fix named', (_name, bad) => {
    const { source, signed } = sign({ inputDecl: bad });
    const r = verifyRequest(signed, ctx(source.publicKey));
    expect(r).toMatchObject({ ok: false, reason: 'bad-input-declaration' });
    expect(r.ok === false && r.message).toMatch(/--stdin-format|--stdin-chars|--stdin-max/);
  });
  it('a declaration that is not an object is malformed', () => {
    const { source, signed } = sign({ inputDecl: 'json' });
    expect(verifyRequest(signed, ctx(source.publicKey))).toMatchObject({ ok: false, reason: 'malformed' });
  });
});

describe('the held request keeps the declaration, the audit line carries it', () => {
  it('HoldTable stores the declaration of the caller next to the digest', () => {
    const table = new HoldTable();
    const r = table.admit({ id: 'id-1', peer: SOURCE, shell: 'sh', command: 'task x', now: NOW, requestedSeconds: 600, capSeconds: 1800, input: payload, inputDecl: decl() });
    expect(r.ok && r.hold.inputDecl).toEqual(decl());
  });
});

describe('the Requests summary and layout use the declared rule, never the payload', () => {
  const T0 = Date.UTC(2026, 10, 20, 12, 0, 0) / 1000;
  const log = (entries: Array<Record<string, Json>>): string[] => {
    const lines: string[] = [];
    let prev = GENESIS_HASH;
    entries.forEach((entry, seq) => {
      const r = appendAudit({ prevHash: prev, seq, entry });
      lines.push(r.line);
      prev = r.hash;
    });
    return lines;
  };
  const heldLine = (extra: Record<string, Json>): Record<string, Json> => ({ ts: new Date(T0 * 1000).toISOString(), event: 'held', source: SOURCE, id: 'id-1', shell: 'sh', command: 'task x', deadline: T0 + 600, waitSeconds: 600, ...extra });
  const options = { now: T0 + 100, isAllowed: () => false };
  const digest = inputDigest(payload);

  it('hands on the declaration of the audit line', () => {
    const summary = summarizeRequests(log([heldLine({ input: digest, inputDecl: decl() as unknown as Json })]), options);
    expect(summary.waiting[0]?.inputDecl).toEqual(decl());
  });
  it('an invalid declaration in the log is dropped, the request is still listed', () => {
    const summary = summarizeRequests(log([heldLine({ input: digest, inputDecl: { format: 'xml' } })]), options);
    expect(summary.waiting).toHaveLength(1);
    expect(summary.waiting[0]?.inputDecl).toBeUndefined();
  });

  const waiting = (over: Partial<WaitingRequest>): WaitingRequest => ({ id: 'abcdef12-3456-4789-8abc-def012345678', peer: SOURCE, peerName: 'midgard2', shell: 'sh', command: 'task x', since: NOW - 60, deadline: NOW + 540, ...over });
  const layoutInput = (w: WaitingRequest[]): RequestsLayoutInput => ({ machine: { name: 'thinkcentre', policyMode: 'admin' }, remote: false, adminKeyHere: true, now: NOW, waiting: w, pending: [], pendingTotal: 0, allowedNow: 0, logPresent: true, full: true, age: () => 'now' });

  it('the allow command is built from the declaration verbatim', () => {
    const d = decl({ chars: ['letters', 'json'] });
    expect(allowCommand({ shell: 'sh', command: 'task x', inputDecl: d }, { name: 'laptop', policyMode: 'admin' })).toBe('machine admin allow laptop --shell sh --stdin json --stdin-chars letters+json -- "task x"');
  });
  it('shows what the caller declared, and that the owner edits and signs', () => {
    const text = layoutRequests(layoutInput([waiting({ input: digest, inputDecl: decl(), inputPreview: { text: '{"op":"get"}', cut: false } })])).join('\n');
    expect(text).toContain('asked by the caller, not decided by you');
    expect(text).toContain('stdin: json, letters+digits+space+json, up to 64 KiB');
    expect(text).toContain('allow: machine admin allow thinkcentre --shell sh --stdin json --stdin-chars letters+digits+space+json -- "task x"');
    expect(text).not.toContain('smallest families that cover it');
  });
  it('says, as a warning, that the Allow accepts stdin and that the caller asked for it (user feedback 2026-12-06)', () => {
    const lines = layoutRequests(layoutInput([waiting({ input: digest, inputDecl: decl(), inputPreview: { text: '{"op":"get"}', cut: false } })]));
    const at = lines.findIndex((l) => l.includes('[warn] abcdef12: the Allow accepts stdin, asked by the caller, not decided by you'));
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe('    stdin: json, letters+digits+space+json, up to 64 KiB');
  });
  it('a held payload without a declaration (an older log line) suggests nothing from the payload', () => {
    const text = layoutRequests(layoutInput([waiting({ input: digest, inputPreview: { text: '{"op":"get"}', cut: false } })])).join('\n');
    expect(text).toContain('allow: machine admin allow thinkcentre --shell sh -- "task x"');
  });
});

describe('run --json code for a declaration that is missing', () => {
  it('keeps refused:input-declaration-missing right after failed (refused:cannot-be-allowed and refused:deny-listed are appended after it)', () => {
    expect(RUN_CODES.at(-3)).toBe('refused:input-declaration-missing');
  });
  it('maps the reason input-declaration-missing', () => {
    expect(refusalDocument({ type: 'refused', reason: 'input-declaration-missing', message: 'm' }, 't', { sentInput: true })).toMatchObject({ code: 'refused:input-declaration-missing' });
  });
  it('maps the reason bad-input-declaration to refused:other', () => {
    expect(refusalDocument({ type: 'refused', reason: 'bad-input-declaration', message: 'm' }, 't', { sentInput: true })).toMatchObject({ code: 'refused:other' });
  });
});
