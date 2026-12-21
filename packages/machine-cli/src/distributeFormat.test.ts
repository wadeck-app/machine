import { describe, expect, it } from 'vitest';
import { formatDistribution, type DistributionReport } from './distribute.js';

// The text of a distribution (D-out-api, task 6iheqkex B1): one line per machine, a summary and ONE Fix line only when something needs action, and no word about the relay
// unless one is actually in use. Exact texts: a change of wording is a change of these tests.

const base: DistributionReport = { delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 3 };
const direct = (name: string): NonNullable<DistributionReport['direct']>[number] => ({ toUuid: `u-${name}`, toName: name, kind: 'peer', outcome: 'installed', ms: 412 });
const RETRY = 'machine admin distribute thinkcentre';

describe('formatDistribution: the four cases', () => {
  it('ok: one line per machine, nothing else', () => {
    const text = formatDistribution({ ...base, direct: [direct('thinkcentre'), direct('mac-m2'), direct('pc-x')] }, 'the approval', RETRY);
    expect(text).toMatchObject({ failed: false, err: '' });
    expect(text.out).toBe('  thinkcentre   delivered\n  mac-m2        delivered\n  pc-x          delivered\n');
  });

  it('ok, 3 machines: at most 4 lines (line budget)', () => {
    const text = formatDistribution({ ...base, direct: [direct('thinkcentre'), direct('mac-m2'), direct('pc-x')] }, 'the approval', RETRY);
    expect((text.out + text.err).split('\n').filter((l) => l !== '').length).toBeLessThanOrEqual(4);
  });

  it('offline with no relay: the row, one summary, one Fix line; no word about a relay; the cause is detail', () => {
    const text = formatDistribution(
      { ...base, machines: 2, direct: [direct('thinkcentre')], offline: [{ toUuid: 'u-mac-m2', toName: 'mac-m2', kind: 'peer', cause: 'connect ECONNREFUSED 10.0.0.5:47921' }] },
      'the approval',
      RETRY,
    );
    expect(text).toMatchObject({ failed: false, err: '' });
    expect(text.out).toBe(
      [
        '  thinkcentre   delivered',
        '  mac-m2        waiting: offline, not told yet',
        '[warn] the approval stands; not told yet: mac-m2',
        `Fix: when it is back online, run \`${RETRY}\` (safe to run again)`,
        '',
      ].join('\n'),
    );
    expect(text.out + text.err).not.toMatch(/relay/i);
    expect(text.detail?.join('\n')).toContain('mac-m2: connect ECONNREFUSED 10.0.0.5:47921');
  });

  it('failed: the row with its cause, the summary and the Fix line are on the error output', () => {
    const message = 'pc-x refused the document (unverified): if pc-x runs an older build, run `machine cli update` there';
    const text = formatDistribution(
      { ...base, machines: 2, direct: [direct('thinkcentre')], failures: [{ toUuid: 'u-pc-x', toName: 'pc-x', kind: 'peer', id: 'doc1', message }] },
      'the approval',
      RETRY,
    );
    expect(text.failed).toBe(true);
    expect(text.out).toBe('  thinkcentre   delivered\n');
    expect(text.err).toBe(
      [
        `  pc-x          failed: ${message}`,
        '[error] the approval stands (nothing was undone); not told: pc-x',
        `Fix: fix the cause above, then run \`${RETRY}\` (safe to run again)`,
        '',
      ].join('\n'),
    );
    expect(text.out + text.err).not.toMatch(/relay/i);
    expect(text.detail?.join('\n')).toContain('pc-x: peer document doc1 not stored');
  });

  it('mixed: delivered, offline and failed; a single Fix line, on the error output', () => {
    const text = formatDistribution(
      {
        ...base,
        direct: [direct('thinkcentre')],
        offline: [{ toUuid: 'u-mac-m2', toName: 'mac-m2', kind: 'peer', cause: 'no answer' }],
        failures: [{ toUuid: 'u-pc-x', toName: 'pc-x', kind: 'peer', id: undefined, message: 'the registration of "pc-x" has expired: approve it again' }],
      },
      'the approval',
      RETRY,
    );
    expect(text.failed).toBe(true);
    expect(text.out).toBe(['  thinkcentre   delivered', '  mac-m2        waiting: offline, not told yet', '[warn] the approval stands; not told yet: mac-m2', ''].join('\n'));
    expect(text.err).toBe(
      [
        '  pc-x          failed: the registration of "pc-x" has expired: approve it again',
        '[error] the approval stands (nothing was undone); not told: pc-x',
        `Fix: fix the cause above, then run \`${RETRY}\` (safe to run again)`,
        '',
      ].join('\n'),
    );
    expect(`${text.out}${text.err}`.match(/^Fix:/gm)).toHaveLength(1);
  });
});

describe('formatDistribution: the relay is named only when one is in use', () => {
  it('a machine the relay holds the document for: a row naming it, no summary, no Fix (nothing to do)', () => {
    const text = formatDistribution(
      {
        ...base,
        machines: 2,
        delivered: 1,
        direct: [direct('thinkcentre')],
        fallbacks: [{ toUuid: 'u-mac-m2', toName: 'mac-m2', kind: 'peer', code: 'unreachable', cause: 'connect timed out', ms: 3000 }],
      },
      'the approval',
      RETRY,
    );
    expect(text.out).toBe('  thinkcentre   delivered\n  mac-m2        waiting: not reachable, the relay holds it until it returns\n');
    expect(text.detail?.join('\n')).toContain('mac-m2: not reachable directly (connect timed out)');
    expect(text.detail?.join('\n')).toContain('1 document(s) stored by the relay for 1 machine(s)');
  });

  it('a machine that did not take the document directly (older build): its cause and fix stay on the row', () => {
    const cause = 'old runs an older build: run `machine cli update` on old';
    const text = formatDistribution({ ...base, machines: 1, delivered: 1, fallbacks: [{ toUuid: 'u-old', toName: 'old', kind: 'policy', code: 'peer-too-old', cause, ms: 5 }] }, 'the policy', 'retry');
    expect(text.out).toBe(`  old   waiting: stored by the relay, not taken directly: ${cause}\n`);
  });

  it('documents stored with no direct channel in use: names unknown, one line with the count', () => {
    const text = formatDistribution({ ...base, machines: 2, delivered: 2 }, 'the approval', RETRY);
    expect(text.out).toBe('  stored by the relay for 2 machine(s): each installs it at its next inbox check\n');
  });

  it('an aborted run names the relay and the token, once, with the Fix', () => {
    const text = formatDistribution(
      { ...base, machines: 2, aborted: true, failures: [{ toUuid: 'u-a', toName: 'a', kind: 'peer', id: 'd', message: 'the admin relay token was refused (401): run `machine admin login`' }] },
      'the approval',
      RETRY,
    );
    expect(text.err).toBe(
      [
        '  a   failed: the admin relay token was refused (401): run `machine admin login`',
        '[error] the relay or the admin token cannot be used: the remaining machines were not tried',
        '[error] the approval stands (nothing was undone); not told: a',
        `Fix: fix the cause above, then run \`${RETRY}\` (safe to run again)`,
        '',
      ].join('\n'),
    );
  });
});

describe('formatDistribution: the other lines', () => {
  it('no other peer: one line, then the machines that got the list of notice recipients', () => {
    const text = formatDistribution({ ...base, machines: 0, noticeLists: 1, noticeDirectNames: ['newbox'] }, 'the approval', RETRY);
    expect(text.out).toBe('[ok] no other peer to inform\n  newbox   delivered\n');
  });

  it('a machine handed the documents over its introduction connection', () => {
    const text = formatDistribution({ ...base, machines: 1, direct: [{ ...direct('newbox'), handedOver: true }] }, 'the approval', RETRY);
    expect(text.out).toBe('  newbox   handed over: it installs it once its security code is confirmed\n');
  });

  it('warnings keep their [warn] line; the sealed-documents note and the already-there count are detail, not output', () => {
    const text = formatDistribution({ ...base, machines: 1, delivered: 1, alreadyThere: 2, direct: [direct('laptop')], warnings: ["laptop's clock is 3 min behind"] }, 'the policy', 'retry');
    expect(text.out).toBe("  laptop   delivered\n[warn] laptop's clock is 3 min behind\n");
    expect(text.detail?.join('\n')).toMatch(/sealed to each machine/);
    expect(text.detail?.join('\n')).toMatch(/2 already there/);
  });
});
