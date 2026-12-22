import { describe, expect, it } from 'vitest';
import { formatList, type CandidacyView } from './adminApprove.js';

// `machine admin` and `machine admin approve` with several candidacies: one line per candidacy, no blank lines, one closing line. Pure.

const NOW = 1_000_000;
const view = (over: Partial<CandidacyView>): CandidacyView =>
  ({ id: 'abc123', name: 'laptop', hostname: 'LAPTOP-1', identityPublicKey: 'k', random: 'r', observedIp: '10.0.0.5', createdAt: NOW - 30, expiresAt: NOW + 800, uuid: undefined, uuidBound: undefined, boundTokenLabel: undefined, boundToCandidateToken: undefined, policyMode: 'admin', policyModeUnusable: false, fingerprint: undefined, code: '12345678', blockers: [], ...over }) as CandidacyView;

describe('formatList', () => {
  it('read-only: a header, one line per candidacy, one closing line', () => {
    expect(formatList([view({}), view({ id: 'def456', name: 'box', observedIp: '10.0.0.6', createdAt: NOW - 300 })], NOW, false, true)).toBe(
      [
        '2 pending candidacies waiting for approval:',
        '  abc123  laptop  host LAPTOP-1  from 10.0.0.5  age 30 s  allow list admin',
        '  def456  box  host LAPTOP-1  from 10.0.0.6  age 5 min  allow list admin',
        'Approve: machine admin approve [<id>] (a unique prefix of the id is enough)',
        '',
      ].join('\n'),
    );
  });

  it('a blocker stays under its candidacy, on one line', () => {
    const text = formatList([view({ blockers: ['the key is unusable'] })], NOW, false, true).split('\n');
    expect(text[1]).toContain('abc123');
    expect(text[2]).toBe('    [warn] cannot be approved: the key is unusable');
  });

  it('when approve itself lists (several pending): the same lines, its own header and closing line', () => {
    const text = formatList([view({}), view({ id: 'def456' })], NOW, false).split('\n');
    expect(text[0]).toBe('2 pending candidacy(ies); approve one with `machine admin approve <id>` (a unique prefix of the id is enough):');
    expect(text).toHaveLength(4);
  });
});
