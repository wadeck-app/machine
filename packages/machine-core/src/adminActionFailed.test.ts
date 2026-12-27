import { describe, expect, it } from 'vitest';
import { ADMIN_ACTIONS, ADMIN_FAILURE_MAX_COMMAND, ADMIN_FAILURE_MAX_MESSAGE, adminActionFailedEntry, describeAdminActionFailed, parseAdminActionFailed } from './adminActionFailed.js';

const UUID = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const base = { action: 'allow', via: 'page', stage: 'derive', reason: 'not-signable', message: 'token 2 is not a valid fixed word: nothing was signed', target: { uuid: UUID, name: 'mac-m2' }, shell: 'sh', command: 'git <name>' };

const ok = (raw: unknown, via: ReadonlyArray<'page' | 'cli' | 'daemon'> = ['page', 'cli']) => {
  const r = parseAdminActionFailed(raw, { via });
  if (!r.ok) {
    throw new Error(r.message);
  }
  return r.value;
};
const bad = (raw: unknown, via: ReadonlyArray<'page' | 'cli' | 'daemon'> = ['page', 'cli']) => {
  const r = parseAdminActionFailed(raw, { via });
  if (r.ok) {
    throw new Error('expected a refusal');
  }
  return r.message;
};

describe('parseAdminActionFailed (the report of a failed admin action: strict, bounded)', () => {
  it('accepts the report of a refused Allow with its command, target and stage', () => {
    expect(ok(base)).toMatchObject({ action: 'allow', via: 'page', stage: 'derive', reason: 'not-signable', shell: 'sh', command: 'git <name>', target: { uuid: UUID, name: 'mac-m2' } });
  });

  it('refuses a field it does not know, naming it', () => {
    expect(bad({ ...base, passphrase: 'x' })).toMatch(/"passphrase" is not a field of an admin-action-failed report/);
  });

  it('refuses an action outside the known list, listing the list', () => {
    const message = bad({ ...base, action: 'format-disk' });
    expect(message).toContain('"format-disk"');
    for (const a of ADMIN_ACTIONS) expect(message).toContain(a);
  });

  it('refuses a via that the caller is not allowed to claim', () => {
    expect(bad({ ...base, via: 'daemon' })).toMatch(/via/);
    expect(ok({ ...base, via: 'daemon' }, ['daemon']).via).toBe('daemon');
  });

  it('refuses a stage, a reason code or a target uuid of the wrong shape', () => {
    expect(bad({ ...base, stage: 'later' })).toMatch(/stage/);
    expect(bad({ ...base, reason: 'Has Spaces' })).toMatch(/reason/);
    expect(bad({ ...base, target: { uuid: 'not-a-uuid', name: 'x' } })).toMatch(/target\.uuid/);
    expect(bad({ ...base, target: { name: 'x', other: 1 } })).toMatch(/target/);
  });

  it('takes a command only for the actions that carry one, and only a known shell', () => {
    expect(bad({ ...base, action: 'revoke' })).toMatch(/command/);
    expect(bad({ ...base, shell: 'fish' })).toMatch(/shell/);
  });

  it('refuses a missing message and a text that is not text', () => {
    const { message: _m, ...without } = base;
    expect(bad(without)).toMatch(/message/);
    expect(bad({ ...base, message: 12 })).toMatch(/message/);
    expect(bad('text')).toMatch(/object/);
  });

  it('refuses a text far beyond the bound instead of storing a cut megabyte', () => {
    expect(bad({ ...base, message: 'x'.repeat(30_000) })).toMatch(/too long/);
  });
});

describe('adminActionFailedEntry (what the audit log keeps)', () => {
  it('keeps the action, the target, the stage, the reason, the command and the whole message, labelled by its origin', () => {
    const entry = adminActionFailedEntry(ok(base), '2026-12-01T10:00:00.000Z');
    expect(entry).toEqual({
      ts: '2026-12-01T10:00:00.000Z',
      event: 'admin-action-failed',
      action: 'allow',
      via: 'page',
      reported: true,
      stage: 'derive',
      reason: 'not-signable',
      message: 'token 2 is not a valid fixed word: nothing was signed',
      target: UUID,
      targetName: 'mac-m2',
      shell: 'sh',
      command: 'git <name>',
    });
  });

  it('marks only the page as a witness of its own failure (the daemon did not see it), not the cli or the daemon', () => {
    expect(adminActionFailedEntry(ok({ ...base, via: 'cli' }), 't')['reported']).toBeUndefined();
    expect(adminActionFailedEntry(ok({ ...base, via: 'daemon' }, ['daemon']), 't')['reported']).toBeUndefined();
  });

  it('bounds the command at 2048 and the message at 1000, and escapes what is not printable ASCII', () => {
    const entry = adminActionFailedEntry(ok({ ...base, command: `a\nb${'c'.repeat(3000)}`, message: `line1\nline2 ${'m'.repeat(2000)}` }), 't');
    expect((entry['command'] as string).length).toBeLessThanOrEqual(ADMIN_FAILURE_MAX_COMMAND + 3);
    expect(entry['command']).toMatch(/^a\?b/);
    expect((entry['message'] as string).length).toBeLessThanOrEqual(ADMIN_FAILURE_MAX_MESSAGE + 3);
    expect(entry['message']).not.toMatch(/\n/);
  });

  it('never carries a field that the report did not have (no signature, no payload, no passphrase)', () => {
    const keys = Object.keys(adminActionFailedEntry(ok(base), 't')).sort();
    expect(keys).toEqual(['action', 'command', 'event', 'message', 'reason', 'reported', 'shell', 'stage', 'target', 'targetName', 'ts', 'via']);
  });

  it('carries how many reports the flood guard dropped before this one', () => {
    expect(adminActionFailedEntry(ok(base), 't', { droppedBefore: 7 })['droppedBefore']).toBe(7);
  });
});

describe('describeAdminActionFailed (the one line of machine log, requests --history and the Activity page)', () => {
  it('says what failed, where, at which step, the command, the cause and who reported it', () => {
    const line = describeAdminActionFailed(adminActionFailedEntry(ok(base), 't'));
    expect(line).toBe('Allow on mac-m2 failed at derive: sh "git <name>": token 2 is not a valid fixed word: nothing was signed [not-signable] (reported by the page)');
  });

  it('words a cli failure without a target or command', () => {
    const line = describeAdminActionFailed(adminActionFailedEntry(ok({ action: 'distribute', via: 'cli', stage: 'send', reason: 'delivery-failed', message: 'laptop did not store it' }), 't'));
    expect(line).toBe('Distribute failed at send: laptop did not store it [delivery-failed] (cli)');
  });

  it('tolerates an entry edited by hand: unknown values are shown escaped and bounded, never thrown', () => {
    const line = describeAdminActionFailed({ event: 'admin-action-failed', action: 42, message: 'x\u001b[31m' });
    expect(line).toContain('?[31m');
  });
});
