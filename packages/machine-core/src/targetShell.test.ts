import { describe, expect, it } from 'vitest';
import { platformOfShell, resolveTargetShell, type TargetShellInput } from './targetShell.js';

const base: TargetShellInput = { verb: 'allow', reference: 'thinkcentre', targetName: 'thinkcentre', toSelf: false, selfPlatform: 'win32' };

describe('platformOfShell', () => {
  it('cmd and ps are windows, sh and bash are posix', () => {
    expect(['cmd', 'ps', 'sh', 'bash'].map((s) => platformOfShell(s as never))).toEqual(['windows', 'windows', 'posix', 'posix']);
  });
});

describe('resolveTargetShell', () => {
  it('a remote target with no known platform and no --shell is a failure with the fix, never a guess', () => {
    expect(resolveTargetShell(base)).toEqual({
      ok: false,
      cause: 'the platform of "thinkcentre" is not known on this machine, so its shell is not guessed (a command signed with the wrong shell is refused as not-listed, or cannot run there)',
      fix: 'machine admin allow thinkcentre --shell <cmd|ps|sh|bash> -- <command> (cmd or ps on Windows, sh or bash on Linux or macOS), or once for every command: machine peer connect thinkcentre --shell <shell>',
    });
  });

  it('block names its own verb in the fix', () => {
    const r = resolveTargetShell({ ...base, verb: 'block' });
    expect(r.ok === false && r.fix).toMatch(/^machine admin block thinkcentre --shell <cmd\|ps\|sh\|bash> -- <command>/);
  });

  it('the fix names the reference the user typed', () => {
    const r = resolveTargetShell({ ...base, reference: 'box' });
    expect(r.ok === false && r.fix).toMatch(/^machine admin allow box --shell .*machine peer connect box --shell/);
  });

  it('a remote target with a default shell on this machine uses it, and says why', () => {
    expect(resolveTargetShell({ ...base, peerDefault: 'sh' })).toEqual({
      ok: true,
      shell: 'sh',
      said: 'shell "sh": the default of "thinkcentre" on this machine (machine peer connect thinkcentre --shell); --shell overrides it',
    });
  });

  it('this machine as the target uses the shell of its own platform, and says so', () => {
    expect(resolveTargetShell({ ...base, toSelf: true })).toEqual({ ok: true, shell: 'cmd', said: 'shell "cmd": this machine is the target and runs Windows; --shell overrides it' });
    expect(resolveTargetShell({ ...base, toSelf: true, selfPlatform: 'linux' })).toEqual({ ok: true, shell: 'sh', said: 'shell "sh": this machine is the target and runs Linux; --shell overrides it' });
    expect(resolveTargetShell({ ...base, toSelf: true, selfPlatform: 'darwin' })).toEqual({ ok: true, shell: 'sh', said: 'shell "sh": this machine is the target and runs macOS; --shell overrides it' });
  });

  it('an explicit shell on a target of unknown platform is used as typed, silently', () => {
    expect(resolveTargetShell({ ...base, explicit: 'sh' })).toEqual({ ok: true, shell: 'sh' });
  });

  it('an explicit shell that matches the known platform is silent', () => {
    expect(resolveTargetShell({ ...base, toSelf: true, explicit: 'cmd' })).toEqual({ ok: true, shell: 'cmd' });
    expect(resolveTargetShell({ ...base, peerDefault: 'sh', explicit: 'bash' })).toEqual({ ok: true, shell: 'bash' });
  });

  it('an explicit shell that contradicts this machine as the target is refused with the fix', () => {
    expect(resolveTargetShell({ ...base, toSelf: true, selfPlatform: 'linux', explicit: 'cmd', targetName: 'laptop', reference: 'laptop' })).toEqual({
      ok: false,
      cause: 'shell "cmd" is a Windows shell and "laptop" (this machine) runs Linux: the entry could never run there',
      fix: 'machine admin allow laptop --shell sh -- <command> (sh or bash on Linux or macOS)',
    });
    expect(resolveTargetShell({ ...base, toSelf: true, selfPlatform: 'win32', explicit: 'bash' })).toEqual({
      ok: false,
      cause: 'shell "bash" is a Linux/macOS shell and "thinkcentre" (this machine) runs Windows: the entry could never run there',
      fix: 'machine admin allow thinkcentre --shell cmd -- <command> (cmd or ps on Windows)',
    });
  });

  it('an explicit shell that contradicts the default shell of a peer is only warned about, the user may know better', () => {
    expect(resolveTargetShell({ ...base, peerDefault: 'sh', explicit: 'cmd' })).toEqual({
      ok: true,
      shell: 'cmd',
      warn: 'shell "cmd" is a Windows shell but the default shell of "thinkcentre" on this machine is "sh" (a Linux/macOS shell): the entry cannot run there if that machine is not Windows. Fix: machine peer connect thinkcentre --shell cmd, if the default is the wrong one',
    });
  });
});
