import { describe, expect, it } from 'vitest';
import { formatDistribution, type DistributionReport } from './distribute.js';

// Deny list, stage 2, threat question (a), a2 (deny-list.md): a target older than the deny list refuses the document (fail closed on the NEW document: its previous list stays in
// force). The admin side says it, with the fix, instead of leaving a green report for a block that is not in force.

const report = (over: Partial<DistributionReport>): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, ...over });
const fallback = (cause: string): NonNullable<DistributionReport['fallbacks']> => [{ toUuid: 'u1', toName: 'laptop', kind: 'policy', code: 'refused', cause, ms: 5 }];

describe('formatDistribution: a policy with blocks that a target may not know', () => {
  it('a direct refusal as malformed, or naming the field deny, adds the hint with the fix and what is NOT in force', () => {
    for (const cause of ['laptop refused the document (malformed): policy: unknown field "deny"', 'policy refused (malformed): bad policy']) {
      const text = formatDistribution(report({ delivered: 1, direct: [], fallbacks: fallback(cause) }), 'the signed policy', 'retry', { denyPolicy: true, machine: 'laptop' });
      expect(text.out, cause).toContain('laptop may predate the deny list');
      expect(text.out, cause).toContain('machine cli update` ON laptop');
      expect(text.out, cause).toMatch(/block is NOT in force there until then \(its previous list still applies\)/);
    }
  });

  it('no hint for a policy without blocks, for another cause, or when no option is given (every other caller is unchanged)', () => {
    const cause = 'laptop refused the document (malformed): policy: unknown field "deny"';
    expect(formatDistribution(report({ delivered: 1, direct: [], fallbacks: fallback(cause) }), 'the signed policy', 'retry', { denyPolicy: false, machine: 'laptop' }).out).not.toContain('predate the deny list');
    expect(formatDistribution(report({ delivered: 1, direct: [], fallbacks: fallback(cause) }), 'the signed policy', 'retry').out).not.toContain('predate the deny list');
    expect(formatDistribution(report({ delivered: 1, direct: [], fallbacks: fallback('laptop is not reachable') }), 'the signed policy', 'retry', { denyPolicy: true, machine: 'laptop' }).out).not.toContain('predate the deny list');
  });

  it('a failure of the relay naming the same cause also gets the hint, once', () => {
    const text = formatDistribution(
      report({ failures: [{ toUuid: 'u1', toName: 'laptop', kind: 'policy', id: 'x', message: 'refused: unknown field "deny"' }] }),
      'the signed policy',
      'retry',
      { denyPolicy: true, machine: 'laptop' },
    );
    expect(text.err.match(/may predate the deny list/g)).toHaveLength(1);
  });
});
