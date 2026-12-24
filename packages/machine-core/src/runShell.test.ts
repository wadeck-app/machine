import { describe, expect, it } from 'vitest';
import type { PolicyEntry, Shell } from './policy.js';
import { resolveCallShell, type CallShellInput } from './runShell.js';

// MACH-248: the default shell of a call comes from the TARGET (its peer default, the entries signed for it), never from the caller's platform when the target tells otherwise.

const exact = (shell: Shell, command: string): PolicyEntry => ({ shell, command }) as PolicyEntry;
const base: CallShellInput = { peerName: 'mac-m2', reference: 'mac-m2', callerPlatform: 'win32', command: 'uptime' };

describe('resolveCallShell', () => {
  it('--shell always wins', () => {
    expect(resolveCallShell({ ...base, explicit: 'ps', entries: [exact('sh', 'uptime')] })).toMatchObject({ ok: true, shell: 'ps', source: 'explicit' });
  });

  it('an unknown --shell is an error, never a fallback', () => {
    expect(() => resolveCallShell({ ...base, explicit: 'zsh' })).toThrow(/unknown shell "zsh": expected one of cmd, ps, bash, sh/);
  });

  it('the default set for the peer wins over the entries', () => {
    expect(resolveCallShell({ ...base, peerDefault: 'bash', entries: [exact('sh', 'uptime')] })).toMatchObject({ ok: true, shell: 'bash', source: 'peer-default' });
  });

  it('Windows caller -> Unix peer: the only entry matching the command is signed for sh, so the shell is sh (not cmd)', () => {
    const r = resolveCallShell({ ...base, entries: [exact('sh', 'uptime'), exact('sh', 'df -h')] });
    expect(r).toMatchObject({ ok: true, shell: 'sh', source: 'entry' });
    expect(r.ok && r.why).toMatch(/signed for sh/);
  });

  it('Unix caller -> Windows peer: the matching entry is cmd', () => {
    expect(resolveCallShell({ ...base, callerPlatform: 'linux', entries: [exact('cmd', 'uptime')] })).toMatchObject({ ok: true, shell: 'cmd', source: 'entry' });
  });

  it('several shells match the command: a failure naming the shells and the exact fix', () => {
    const r = resolveCallShell({ ...base, entries: [exact('sh', 'uptime'), exact('bash', 'uptime')] });
    expect(r).toEqual({
      ok: false,
      cause: 'the command "uptime" is allowed for mac-m2 under several shells (bash, sh): the shell is part of the exact entry and is not guessed',
      fix: 'machine run mac-m2 --shell bash -- uptime (or --shell sh)',
    });
  });

  it('no entry matches but every entry is for one shell: that shell (the refusal is then about the command, not the shell)', () => {
    expect(resolveCallShell({ ...base, command: 'reboot', entries: [exact('sh', 'uptime')] })).toMatchObject({ ok: true, shell: 'sh', source: 'entries-shell' });
  });

  it('no entry matches and the entries are for sh and bash: the platform default of the entries (sh)', () => {
    expect(resolveCallShell({ ...base, command: 'reboot', entries: [exact('sh', 'uptime'), exact('bash', 'df')] })).toMatchObject({ ok: true, shell: 'sh', source: 'entries-platform' });
  });

  it('no entry matches and the entries mix Windows and Unix shells: a failure with the fix', () => {
    const r = resolveCallShell({ ...base, command: 'reboot', entries: [exact('sh', 'uptime'), exact('cmd', 'ver')] });
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.fix).toBe('machine run mac-m2 --shell <cmd|ps|bash|sh> -- reboot');
  });

  it('unknown target (no peer default, no entries known here): the platform of the caller, said as an assumption with the fix', () => {
    const r = resolveCallShell(base);
    expect(r).toMatchObject({ ok: true, shell: 'cmd', source: 'assumed' });
    expect(r.ok && r.why).toBe('assumed: the platform of this machine, nothing is known of the platform of mac-m2 here; if it differs: machine run mac-m2 --shell <cmd|ps|bash|sh> -- uptime, or once: machine peer connect mac-m2 --shell <shell>');
  });

  it('unknown target, Unix caller: sh', () => {
    expect(resolveCallShell({ ...base, callerPlatform: 'linux' })).toMatchObject({ ok: true, shell: 'sh', source: 'assumed' });
  });

  it('empty entries are the unknown target', () => {
    expect(resolveCallShell({ ...base, entries: [] })).toMatchObject({ source: 'assumed' });
  });

  it('without a command (a manifest) only the shells of the entries count', () => {
    const { command: _c, ...noCommand } = base;
    expect(resolveCallShell({ ...noCommand, entries: [exact('sh', 'uptime')] })).toMatchObject({ ok: true, shell: 'sh', source: 'entries-shell' });
  });
});
