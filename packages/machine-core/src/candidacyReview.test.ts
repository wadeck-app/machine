import { describe, expect, it } from 'vitest';
import { candidacyCode, generateSigningKeyPair, newCandidacyRandom } from './index.js';
import { checkRelayUrl, localModeApprovalNotice, printableAscii, reviewCandidacy } from './candidacyReview.js';

const NOW = 1_800_000_000;
const UUID = '0b8a7a52-7f0d-4f0e-8a56-2f0d3a1c9e11';

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const { publicKey } = generateSigningKeyPair();
  return { id: 'cand-1', name: 'laptop', hostname: 'LAPTOP-01', identityPublicKey: publicKey, random: newCandidacyRandom(), uuid: UUID, observedIp: '203.0.113.7', createdAt: NOW - 90, expiresAt: NOW + 800, ...overrides };
}
const kinds = (raw: unknown): string[] => reviewCandidacy(raw, NOW).problems.map((p) => p.kind);

describe('reviewCandidacy (the relay is untrusted: structured problems, code recomputed)', () => {
  it('a good candidacy has no problem and the code recomputed from the key and random as received', () => {
    const c = candidate();
    const v = reviewCandidacy(c, NOW);
    expect(v.problems).toEqual([]);
    expect(v.code).toBe(candidacyCode(c['identityPublicKey'] as string, c['random'] as string));
    expect(v).toMatchObject({ id: 'cand-1', name: 'laptop', hostname: 'LAPTOP-01', uuid: UUID, createdAt: NOW - 90, expiresAt: NOW + 800, rebind: false });
  });
  it('anything that is not an object is a candidacy that lacks every field', () => {
    for (const raw of [null, 'x', 3, [], undefined]) {
      const v = reviewCandidacy(raw, NOW);
      expect(v.code).toBeUndefined();
      expect(v.problems.filter((p) => p.kind === 'missing').map((p) => (p as { field: string }).field)).toEqual(['id', 'name', 'identityPublicKey', 'random', 'createdAt', 'expiresAt']);
    }
  });
  it('reads ISO 8601 dates and epoch seconds', () => {
    const iso = (s: number): string => new Date(s * 1000).toISOString();
    const v = reviewCandidacy(candidate({ createdAt: iso(NOW - 60), expiresAt: iso(NOW + 840) }), NOW);
    expect(v.problems).toEqual([]);
    expect([v.createdAt, v.expiresAt]).toEqual([NOW - 60, NOW + 840]);
  });
  it.each([[0], [-5], ['yesterday'], [true], [null], [{}]])('an unusable date %j is a bad-date problem naming the type, never 1970', (bad) => {
    const v = reviewCandidacy(candidate({ createdAt: bad }), NOW);
    expect(v.createdAt).toBeUndefined();
    expect(v.problems).toEqual([{ kind: 'bad-date', field: 'createdAt', type: bad === null ? 'null' : typeof bad }]);
  });
  it('a missing date is a missing problem', () => {
    expect(kinds(candidate({ expiresAt: undefined }))).toEqual(['missing']);
  });
  it('flags an expired candidacy (at the second it expires), with the expiry', () => {
    expect(reviewCandidacy(candidate({ expiresAt: NOW }), NOW).problems).toEqual([{ kind: 'expired', expiresAt: NOW }]);
  });
  it('flags an invalid machine name and a key that is not Ed25519', () => {
    expect(kinds(candidate({ name: 'a b!' }))).toEqual(['bad-name']);
    const v = reviewCandidacy(candidate({ identityPublicKey: 'AAAA' }), NOW);
    expect(v.problems.map((p) => p.kind)).toContain('bad-key');
    expect(v.code).toBeUndefined();
  });
  it('a code that cannot be computed is a problem carrying the reason, and no code', () => {
    const v = reviewCandidacy(candidate({ random: 'not-16-bytes' }), NOW);
    expect(v.code).toBeUndefined();
    expect(v.problems.find((p) => p.kind === 'code-uncomputable')).toBeDefined();
  });
  it('a code of the relay that differs is reported with both codes; the same up to case, dashes and spaces is not', () => {
    const c = candidate();
    const code = candidacyCode(c['identityPublicKey'] as string, c['random'] as string);
    const swapped = reviewCandidacy({ ...c, verificationCode: 'AAAA-BBBB-CCCC-DDDD' }, NOW);
    expect(swapped.problems).toEqual([{ kind: 'relay-code-mismatch', field: 'verificationCode', given: 'AAAA-BBBB-CCCC-DDDD', computed: code }]);
    expect(reviewCandidacy({ ...c, code: code.toLowerCase().replace(/-/g, ' ') }, NOW).problems).toEqual([]);
    expect(kinds({ ...c, code: 'x', verificationCode: 'y', candidacyCode: 'z' })).toEqual(['relay-code-mismatch', 'relay-code-mismatch', 'relay-code-mismatch']);
  });
  it('a relay code is not compared when no code can be computed', () => {
    expect(kinds(candidate({ random: '', code: 'AAAA' }))).toEqual(['missing']);
  });
  it('uuid: missing, not a uuid, upper case', () => {
    expect(kinds(candidate({ uuid: undefined }))).toEqual(['uuid-missing']);
    expect(kinds(candidate({ uuid: 'nope' }))).toEqual(['uuid-invalid']);
    expect(kinds(candidate({ uuid: UUID.toUpperCase() }))).toEqual(['uuid-invalid']);
    expect(kinds(candidate({ uuid: 5 }))).toEqual(['uuid-invalid']);
    expect(reviewCandidacy(candidate({ uuid: 'nope' }), NOW).uuid).toBeUndefined();
  });
  describe('binding (ownership at approval)', () => {
    it('is a rebind only when the uuid is bound to ANOTHER token', () => {
      expect(reviewCandidacy(candidate({ uuidBound: true, boundToCandidateToken: false, boundTokenLabel: '(revoked token)' }), NOW)).toMatchObject({ uuidBound: true, boundToCandidateToken: false, boundTokenLabel: '(revoked token)', rebind: true });
      expect(reviewCandidacy(candidate({ uuidBound: true, boundToCandidateToken: true }), NOW).rebind).toBe(false);
      expect(reviewCandidacy(candidate({ uuidBound: false }), NOW).rebind).toBe(false);
    });
    it('reads a missing boundToCandidateToken as a rebind (safe reading)', () => {
      const v = reviewCandidacy(candidate({ uuidBound: true }), NOW);
      expect(v).toMatchObject({ rebind: true, boundToCandidateToken: undefined, problems: [] });
    });
    it('a non-boolean flag is a problem and is read as unknown (a rebind when uuidBound is true)', () => {
      const v = reviewCandidacy(candidate({ uuidBound: true, boundToCandidateToken: 'yes' }), NOW);
      expect(v.problems).toEqual([{ kind: 'bad-boolean', field: 'boundToCandidateToken' }]);
      expect(v.rebind).toBe(true);
      expect(reviewCandidacy(candidate({ uuidBound: 1 }), NOW).problems).toEqual([{ kind: 'bad-boolean', field: 'uuidBound' }]);
    });
    it('an empty or non-string label is no label', () => {
      expect(reviewCandidacy(candidate({ boundTokenLabel: '' }), NOW).boundTokenLabel).toBeUndefined();
      expect(reviewCandidacy(candidate({ boundTokenLabel: 4 }), NOW).boundTokenLabel).toBeUndefined();
    });
  });
  it('carries the status the relay states, none when it states none', () => {
    expect(reviewCandidacy(candidate({ status: 'pending' }), NOW).relayStatus).toBe('pending');
    expect(reviewCandidacy(candidate(), NOW).relayStatus).toBeUndefined();
  });
  it('keeps the text AS RECEIVED (callers decide what to show): nothing is sanitized here', () => {
    expect(reviewCandidacy(candidate({ hostname: 'a\u001b[31mb' }), NOW).hostname).toBe('a\u001b[31mb');
  });
});

describe('printableAscii', () => {
  it('replaces everything outside printable ASCII with ?', () => {
    expect(printableAscii('a\u001b[31mé\n')).toBe('a?[31m??');
  });
});

describe('checkRelayUrl', () => {
  it('accepts https and loopback http literals, and returns the parsed URL', () => {
    for (const ok of ['https://relay.example.test/', 'http://127.0.0.1:8080', 'http://[::1]:8080', 'https://localhost:1']) {
      const r = checkRelayUrl(ok);
      expect(r.problem).toBeUndefined();
      expect(r.url?.href).toBe(new URL(ok).href);
    }
  });
  it('not-a-url', () => {
    expect(checkRelayUrl('nonsense')).toEqual({ problem: { kind: 'not-a-url' } });
  });
  it.each([['http://localhost:1', 'localhost'], ['http://LOCALHOST:1', 'localhost'], ['http://foo.localhost:1', 'foo.localhost']])('localhost-http for %s names the host', (url, hostname) => {
    expect(checkRelayUrl(url)).toEqual({ problem: { kind: 'localhost-http', hostname } });
  });
  it.each(['http://example.com', 'ftp://x'])('not-https for %s', (url) => {
    expect(checkRelayUrl(url).problem?.kind).toBe('not-https');
  });
  it('credentials and query-or-fragment are problems by default', () => {
    expect(checkRelayUrl('https://u:p@example.com').problem?.kind).toBe('credentials');
    expect(checkRelayUrl('https://u@example.com').problem?.kind).toBe('credentials');
    expect(checkRelayUrl('https://example.com/?a=1').problem?.kind).toBe('query-or-fragment');
    expect(checkRelayUrl('https://example.com/#x').problem?.kind).toBe('query-or-fragment');
  });
  it('with allowCredentialsAndQuery they are not checked (the scheme and loopback rules still are)', () => {
    expect(checkRelayUrl('https://u:p@example.com/?a=1', { allowCredentialsAndQuery: true }).problem).toBeUndefined();
    expect(checkRelayUrl('http://example.com/?a=1', { allowCredentialsAndQuery: true }).problem?.kind).toBe('not-https');
  });
});

describe('reviewCandidacy: the allow list the candidate declared (decision 135, informative, never trusted)', () => {
  it.each(['admin', 'local'] as const)('carries %s', (mode) => {
    const v = reviewCandidacy(candidate({ policyMode: mode }), NOW);
    expect(v.policyMode).toBe(mode);
    expect(v.policyModeUnusable).toBe(false);
    expect(v.problems).toEqual([]);
  });
  it('a candidacy without it (older build or relay) is not declared, and that is not a problem', () => {
    const v = reviewCandidacy(candidate(), NOW);
    expect(v.policyMode).toBeUndefined();
    expect(v.policyModeUnusable).toBe(false);
    expect(v.problems).toEqual([]);
  });
  it.each([['root'], [''], [null], [3], [true], [['local']]])('an unusable value %j is not declared, flagged, and does not block the approval', (bad) => {
    const v = reviewCandidacy(candidate({ policyMode: bad }), NOW);
    expect(v.policyMode).toBeUndefined();
    expect(v.policyModeUnusable).toBe(true);
    expect(v.problems).toEqual([]);
  });
});

describe('localModeApprovalNotice (shown before signing for a candidate that chose local)', () => {
  it('names the machine, the refusal and what the owner does instead', () => {
    const text = localModeApprovalNotice('laptop');
    expect(text).toContain('"laptop" will manage its own allow list');
    expect(text).toContain('Policies you sign for it will be refused there');
    expect(text).toContain('machine policy allow');
  });
});
