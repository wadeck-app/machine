import { describe, expect, it } from 'vitest';
import { partitionStatusLines, statusDetails, statusHead } from './statusScreen.js';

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
  it('enrolled, daemon up: five lines, the state rows aligned, the Version row the CI greps (6 spaces)', () => {
    const lines = statusHead(base);
    expect(lines.join('\n')).toBe(
      [
        'laptop (11111111-2222-3333-4444-555555555555)',
        '  Daemon       running (peer port 6666, pid 4242)',
        '  Enrolled     yes, 2 peers, policy version 3',
        '  Allow list   admin',
        '  Version      2026.12.19-700-aaaaaaaa',
      ].join('\n'),
    );
    expect(lines).toHaveLength(5);
  });

  it('daemon down, not enrolled, local mode: the way to start it is in the Daemon row (no block), problems come after one blank line', () => {
    const lines = statusHead({ ...base, daemon: { running: false as const }, daemonExtra: ['[warn] daemon.port.json is not valid'], daemonSameVersion: undefined, enrolled: false, note: 'not enrolled: pin the admin key', policyMode: 'local', localPolicyKeyId: 'abcd', revocationVersion: undefined, problems: ['registration of dave is broken'] });
    expect(lines.join('\n')).toBe(
      [
        'laptop (11111111-2222-3333-4444-555555555555)',
        '  Daemon       NOT running: `machine startup enable` (at login) or `machine daemon` (now)',
        '  Enrolled     not enrolled: pin the admin key',
        '  Allow list   local (policy key abcd)',
        '  Version      2026.12.19-700-aaaaaaaa',
        '',
        '  [warn] daemon.port.json is not valid',
        '  [warn] registration of dave is broken',
      ].join('\n'),
    );
  });

  it('one peer, no policy yet: said in the row', () => {
    expect(statusHead({ ...base, peers: 1, policyVersion: undefined })[2]).toBe('  Enrolled     yes, 1 peer, no policy (every command is refused)');
  });

  it('a peer that announced another revocation list: one cause, the command in the same line', () => {
    expect(statusHead({ ...base, peersBehind: [{ name: 'dave', seen: 0, ago: '1 min ago' }] }).slice(5).join('\n')).toBe(
      ['', '  [warn] dave announced revocation version 0 at its last handshake, 1 min ago (this machine holds 4): `machine ping dave` checks now'].join('\n'),
    );
  });

  it('the facts the rows leave out go to the log: config folder, revocation version, the version the daemon runs', () => {
    expect(statusDetails(base)).toEqual(['status: config /home/me/.machine', 'status: revocations version 4', 'status: the daemon runs the installed version 2026.12.19-700-aaaaaaaa']);
    expect(statusDetails({ ...base, revocationVersion: undefined, daemonSameVersion: undefined })).toEqual(['status: config /home/me/.machine']);
  });
});

describe('status: the lines of the other modules', () => {
  it('only warnings stay on the screen, indented as the head; the rest is for the log', () => {
    const r = partitionStatusLines([
      'admin key copy: present (admin key abcd)',
      '[warn] request notices: no recipient list yet',
      'discovery: auto, nothing active',
      '[warn] app-core module: registration never attempted. Run `machine cli register`',
      'run: when a target does not allow a command yet: wait 10m',
    ]);
    expect(r.shown).toEqual(['  [warn] request notices: no recipient list yet', '  [warn] app-core module: registration never attempted. Run `machine cli register`']);
    expect(r.hidden).toEqual(['status: admin key copy: present (admin key abcd)', 'status: discovery: auto, nothing active', 'status: run: when a target does not allow a command yet: wait 10m']);
  });

  it('a baseline machine (daemon down, two warnings) fits in 8 lines', () => {
    const head = statusHead({ ...base, daemon: { running: false as const }, daemonSameVersion: undefined, policyVersion: undefined, peers: 0 });
    const extra = partitionStatusLines(['[warn] request notices: no recipient list yet', '[warn] app-core module: registration never attempted']).shown;
    expect([...head, ...(head.includes('') ? [] : ['']), ...extra].length).toBeLessThanOrEqual(8);
  });
});

describe('status: waiting requests (MACH-198)', () => {
  it('a Requests row names the count and the command that lists them, in both modes', () => {
    for (const policyMode of ['admin', 'local'] as const) {
      const lines = statusHead({ ...base, policyMode, requestsWaiting: 3 });
      expect(lines).toContain('  Requests     3 requests waiting: machine requests --full');
    }
    expect(statusHead({ ...base, requestsWaiting: 1 })).toContain('  Requests     1 request waiting: machine requests --full');
  });
  it('no row when nothing waits', () => {
    expect(statusHead({ ...base, requestsWaiting: 0 }).join('\n')).not.toContain('Requests');
    expect(statusHead(base)).toHaveLength(5);
  });
});
