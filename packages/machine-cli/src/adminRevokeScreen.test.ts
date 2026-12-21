import { describe, expect, it } from 'vitest';
import type { DistributionReport } from './distribute.js';
import { revokeIntro, revokeQuestion, revokeResult } from './adminRevoke.js';

// Exact text of the `machine admin revoke` screens: pure functions, no daemon, relay, port or terminal.

const base = { name: 'yoga6', uuid: '33fb1c98-0000-4000-8000-0000000d2884', keyId: 'efc5a8b2', serial: 1797862197 };

const report = (over: Partial<DistributionReport> = {}): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 0, ...over });

const RETRY = 'machine admin distribute 33fb1c98-0000-4000-8000-0000000d2884';
const peers = [
  { uuid: 'u-think', name: 'thinkcentre' },
  { uuid: 'u-mac', name: 'mac-m2' },
  { uuid: 'u-pc', name: 'pc-wfollonier' },
];
const result = (r: DistributionReport, verbose = false, who = peers) => revokeResult({ name: 'yoga6', recipients: who, report: r, retry: RETRY, verbose });

describe('revokeIntro', () => {
  it('without a copy of the admin key: the facts only', () => {
    expect(revokeIntro(base)).toBe(
      ['', '  Revoke yoga6', '    Machine   33fb1c98-0000-4000-8000-0000000d2884', '    Key       efc5a8b2', '    Serial    1797862197', '', ''].join('\n'),
    );
  });

  it('with a copy: one warning, two lines, the date in UTC', () => {
    expect(revokeIntro({ ...base, copySentAt: Date.UTC(2026, 11, 21, 14, 9) / 1000 })).toBe(
      [
        '',
        '  Revoke yoga6',
        '    Machine   33fb1c98-0000-4000-8000-0000000d2884',
        '    Key       efc5a8b2',
        '    Serial    1797862197',
        '',
        '  [warn] yoga6 holds an encrypted copy of the admin key (sent 2026-12-21 14:09 UTC). Revoking does not recall it.',
        '         Passphrase of 20+ random characters: nothing more to do. Shorter one: re-initialize the admin key.',
        '',
        '',
      ].join('\n'),
    );
  });
});

describe('revokeQuestion', () => {
  it('is one short question', () => {
    expect(revokeQuestion('yoga6')).toBe('  Revoke yoga6? [y/N] ');
  });
});

describe('revokeResult', () => {
  it('direct, inbox and offline: one line per machine, no relay word', () => {
    const text = result(
      report({
        delivered: 1,
        machines: 3,
        direct: [{ toUuid: 'u-think', toName: 'thinkcentre', kind: 'revocation', outcome: 'installed', ms: 100 }],
        fallbacks: [{ toUuid: 'u-mac', toName: 'mac-m2', kind: 'revocation', code: 'no-answer', cause: 'cannot connect to "mac-m2" at 192.168.1.212:47921', ms: 3000 }],
        offline: [{ toUuid: 'u-pc', toName: 'pc-wfollonier', kind: 'revocation', cause: 'no answer' }],
        noticeLists: 2,
        noticeDirectNames: ['thinkcentre'],
        noticeNames: ['mac-m2'],
      }),
    );
    expect(text).toBe(
      [
        '  yoga6 revoked.',
        '    thinkcentre      told now',
        '    mac-m2           will be told when it is back',
        '    pc-wfollonier    offline, not told yet',
        '',
        `  Run \`${RETRY}\` when the offline machines are back (safe to run again).`,
        '',
      ].join('\n'),
    );
    expect(text).not.toMatch(/relay|sealed|older build/i);
  });

  it('verbose: the cause of each machine is shown under its line', () => {
    const text = result(
      report({
        delivered: 1,
        machines: 3,
        direct: [{ toUuid: 'u-think', toName: 'thinkcentre', kind: 'revocation', outcome: 'installed', ms: 100 }],
        fallbacks: [{ toUuid: 'u-mac', toName: 'mac-m2', kind: 'revocation', code: 'no-answer', cause: 'cannot connect to "mac-m2" at 192.168.1.212:47921', ms: 3000 }],
        offline: [{ toUuid: 'u-pc', toName: 'pc-wfollonier', kind: 'revocation', cause: 'no answer' }],
      }),
      true,
    );
    expect(text).toBe(
      [
        '  yoga6 revoked.',
        '    thinkcentre      told now (directly, installed, 0.1 s)',
        '    mac-m2           will be told when it is back (stored in the relay inbox; direct: cannot connect to "mac-m2" at 192.168.1.212:47921)',
        '    pc-wfollonier    offline, not told yet (no answer)',
        '',
        `  Run \`${RETRY}\` when the offline machines are back (safe to run again).`,
        '',
      ].join('\n'),
    );
  });

  it('inbox only (no direct path configured): will be told when it is back', () => {
    expect(result(report({ delivered: 2, machines: 2 }), false, peers.slice(0, 2))).toBe(['  yoga6 revoked.', '    thinkcentre    will be told when it is back', '    mac-m2         will be told when it is back', ''].join('\n'));
  });

  it('the older-build note appears only for a machine known to be on an older build', () => {
    const text = result(
      report({
        delivered: 1,
        machines: 1,
        fallbacks: [{ toUuid: 'u-mac', toName: 'mac-m2', kind: 'revocation', code: 'peer-too-old', cause: 'mac-m2 runs an older build', ms: 5 }],
      }),
      false,
      [peers[1]!],
    );
    expect(text).toBe(
      [
        '  yoga6 revoked.',
        '    mac-m2    will be told when it is back',
        '',
        `  [info] mac-m2 runs an older build and drops what it cannot read: run \`machine cli update\` there, then \`${RETRY}\`.`,
        '',
      ].join('\n'),
    );
  });

  it('a failure is named in its line, the detail goes to the error output', () => {
    const text = result(report({ machines: 1, failures: [{ toUuid: 'u-mac', toName: 'mac-m2', kind: 'revocation', id: 'x', message: 'disk full' }] }), false, [peers[1]!]);
    expect(text).toBe(['  yoga6 revoked.', '    mac-m2    not told: failed (details below)', ''].join('\n'));
  });

  it('no other machine', () => {
    expect(result(report(), false, [])).toBe(['  yoga6 revoked.', '    no other machine to tell', ''].join('\n'));
  });

  it('warnings of the distribution (clock skew) are kept as [warn] lines', () => {
    const text = result(report({ delivered: 1, machines: 1, warnings: ['mac-m2 clock is 40 s ahead'] }), false, [peers[1]!]);
    expect(text).toBe(['  yoga6 revoked.', '    mac-m2    will be told when it is back', '', '  [warn] mac-m2 clock is 40 s ahead', ''].join('\n'));
  });
});
