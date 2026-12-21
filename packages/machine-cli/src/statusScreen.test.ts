import { describe, expect, it } from 'vitest';
import { statusHead } from './statusScreen.js';

const base = {
  name: 'laptop',
  uuid: '11111111-2222-3333-4444-555555555555',
  version: '2026.12.19-700-aaaaaaaa',
  configDir: '/home/me/.machine',
  daemon: { running: true as const, peerPort: 6666, pid: 4242 },
  daemonExtra: [] as string[],
  daemonSameVersion: '2026.12.19-700-aaaaaaaa' as string | undefined,
  enrolled: true,
  peers: 2,
  policyVersion: 3 as number | undefined,
  note: undefined as string | undefined,
  policyMode: 'admin' as 'admin' | 'local',
  localPolicyKeyId: undefined as string | undefined,
  revocationVersion: 4 as number | undefined,
  problems: [] as string[],
  peersBehind: [] as Array<{ name: string; seen: number; ago: string }>,
};

describe('status: the head of the screen', () => {
  it('enrolled, daemon up: state rows first, aligned, nothing else', () => {
    expect(statusHead(base).join('\n')).toBe(
      [
        'laptop (11111111-2222-3333-4444-555555555555)',
        '',
        '  Daemon        running (peer port 6666, pid 4242, version 2026.12.19-700-aaaaaaaa, same as installed)',
        '  Enrolled      yes, 2 peer(s), policy version 3',
        '  Allow list    admin (signed by the admin)',
        '  Revocations   version 4',
        '  Version       2026.12.19-700-aaaaaaaa',
        '  Config        /home/me/.machine',
      ].join('\n'),
    );
  });

  it('daemon down, not enrolled, local mode: the fix is a block of commands, problems come after the rows', () => {
    expect(
      statusHead({ ...base, daemon: { running: false as const }, daemonExtra: ['[warn] daemon.port.json is not valid'], daemonSameVersion: undefined, enrolled: false, note: 'not enrolled: pin the admin key', policyMode: 'local', localPolicyKeyId: 'abcd', revocationVersion: undefined, problems: ['registration of dave is broken'] }).join('\n'),
    ).toBe(
      [
        'laptop (11111111-2222-3333-4444-555555555555)',
        '',
        '  Daemon       NOT running',
        '  Enrolled     not enrolled: pin the admin key',
        '  Allow list   local (this machine manages its own list, policy key abcd)',
        '  Version      2026.12.19-700-aaaaaaaa',
        '  Config       /home/me/.machine',
        '',
        '  [warn] daemon.port.json is not valid',
        '  [warn] registration of dave is broken',
        '',
        '  Start the daemon:',
        '    machine startup enable   at login',
        '    machine daemon           now',
      ].join('\n'),
    );
  });

  it('no policy yet: said in the row', () => {
    expect(statusHead({ ...base, policyVersion: undefined })[3]).toBe('  Enrolled      yes, 2 peer(s), no policy (every command is refused)');
  });

  it('a peer that announced another revocation list: one cause, one command on its own line', () => {
    expect(statusHead({ ...base, peersBehind: [{ name: 'dave', seen: 0, ago: '1 min ago' }] }).slice(8).join('\n')).toBe(
      [
        '',
        '  [warn] dave announced revocation version 0 at its last handshake, 1 min ago (this machine holds 4)',
        '  To check now:',
        '    machine ping dave',
      ].join('\n'),
    );
  });
});
