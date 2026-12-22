import type { Json } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { createPolicyAuditor } from './adminPolicyAudit.js';

// The audit line of a policy signed by a CLI command (MACH-149): the daemon, or the process itself when none runs, builds it from COUNTS. Fakes only: no daemon, no file.

const UUID = '11111111-1111-4111-8111-111111111111';
const report = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  via: 'cli',
  target: UUID,
  targetName: 'laptop',
  version: 7,
  baseVersion: 6,
  change: { added: 2, removed: 1, denyAdded: 0, denyRemoved: 0, lifetimes: { permanent: 2, times: 0, until: 0, timesAndUntil: 0 } },
  delivery: 'acknowledged',
  ...over,
});

function setup(write?: (e: Record<string, Json>) => void) {
  const lines: Record<string, Json>[] = [];
  const auditor = createPolicyAuditor({ configDir: 'unused', now: () => 1_800_000_000, write: write ?? ((e) => void lines.push(e)) });
  return { lines, auditor };
}

describe('createPolicyAuditor', () => {
  it('writes ONE admin-policy-signed line, counts only, dated by the clock', () => {
    const { lines, auditor } = setup();
    expect(auditor.record(report())).toEqual({ ok: true, line: expect.stringContaining('Policy v7 signed from the cli for laptop: +2 -1 (permanent 2); acknowledged by the target') });
    expect(lines).toEqual([{ ts: '2027-01-15T08:00:00.000Z', event: 'admin-policy-signed', via: 'cli', target: UUID, targetName: 'laptop', version: 7, baseVersion: 6, added: 2, removed: 1, lifetimes: 'permanent 2', delivery: 'acknowledged' }]);
  });

  it('keeps the cause of a failed delivery, bounded and on one line', () => {
    const { lines, auditor } = setup();
    auditor.record(report({ delivery: 'failed', cause: 'the relay\nrefused it' }));
    expect(lines[0]).toMatchObject({ delivery: 'failed', cause: 'the relay refused it' });
  });

  it.each([
    [{ via: 'page' }, /via/],
    [{ delivery: 'sent-by-pigeon' }, /delivery/],
    [{ version: -1 }, /version/],
    [{ version: 1.5 }, /version/],
    [{ target: '' }, /target/],
    [{ change: { added: 'two' } }, /change/],
    [{ command: 'rm -rf /' }, /command/],
    [{ signature: 'abc' }, /signature/],
  ])('refuses %j naming the field, and writes nothing', (over, message) => {
    const { lines, auditor } = setup();
    const answer = auditor.record(report(over));
    expect(answer).toMatchObject({ ok: false, message: expect.stringMatching(message) });
    expect(lines).toEqual([]);
  });

  it('refuses a payload that is not an object', () => {
    expect(setup().auditor.record('x')).toMatchObject({ ok: false });
  });

  it('says the policy IS signed when the audit log cannot take the line, with the cause and the Fix', () => {
    const { auditor } = setup(() => {
      throw new Error('EACCES: permission denied');
    });
    const answer = auditor.record(report());
    expect(answer).toMatchObject({ ok: false, message: expect.stringMatching(/signed.*EACCES: permission denied.*Fix/s) });
  });
});
