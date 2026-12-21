import { describe, expect, it } from 'vitest';
import { enrolledScreen, postedNext, setupDoneScreen } from './joinScreens.js';

// The end screens of `machine join` and `machine setup`, text for text. Pure functions: no daemon, no port, no relay, no terminal.

const UUID = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const PEER = '4f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5c';
const PEER2 = '5f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5d';
const base = { name: 'laptop', uuid: UUID, adminKeyId: 'abcd1234', peers: [], isAdminMachine: false, allowMode: 'admin' as const, relayUrl: 'https://relay.example' };

describe('join: candidacy posted', () => {
  it('what to run on the admin machine, then here; no explanation', () => {
    expect(postedNext()).toBe('\n  Next, on the admin machine:\n    machine admin approve\n\n  Then here:\n    machine join --resume\n');
  });
});

describe('join: enrolled summary', () => {
  it('a non admin machine, admin manages the allow list, one peer', () => {
    expect(enrolledScreen({ ...base, peers: [{ name: 'desk', uuid: PEER }] })).toBe(
      '[ok] enrolled "laptop"\n' +
        '\n' +
        `  Machine      ${UUID}\n` +
        '  Admin key    abcd1234\n' +
        `  Peers        desk (${PEER})\n` +
        '  Allow list   managed by the network (policy mode admin)\n' +
        '\n  Next:\n' +
        '    machine admin allow <this machine> -- <command>   on the admin machine\n' +
        '    machine status\n',
    );
  });

  it('several peers: one per line, aligned under the first', () => {
    const text = enrolledScreen({ ...base, peers: [{ name: 'desk', uuid: PEER }, { name: 'nas', uuid: PEER2 }] });
    expect(text).toContain(`  Peers        desk (${PEER})\n               nas (${PEER2})\n  Allow list`);
  });

  it('no peer: the admin machine is the first of the network', () => {
    const text = enrolledScreen({ ...base, isAdminMachine: true });
    expect(text).toBe(
      '[ok] enrolled "laptop"\n' +
        '\n' +
        `  Machine      ${UUID}\n` +
        '  Admin key    abcd1234\n' +
        '  Peers        none yet (first machine of the network)\n' +
        '  Allow list   managed by the network (policy mode admin)\n' +
        '\n  Next:\n' +
        '    machine join https://relay.example   on the other machine\n' +
        '    machine admin approve                here\n' +
        '    machine admin allow <machine> -- <command>\n',
    );
  });

  it('local allow list with its key, the address joined through, the admin key copy text and the startup hint', () => {
    const text = enrolledScreen({ ...base, allowMode: 'local', allowKeyId: 'k1', via: '192.168.1.220:47921', adminKeyCopyText: '[info] copy text', startupHint: 'To start machine at login run: machine startup enable\n' });
    expect(text).toBe(
      '[ok] enrolled "laptop"\n' +
        '\n' +
        `  Machine      ${UUID}\n` +
        '  Admin key    abcd1234\n' +
        '  Peers        none\n' +
        '  Joined via   192.168.1.220:47921\n' +
        '  Allow list   managed by this machine (policy mode local, key k1)\n' +
        '\n[info] copy text\n' +
        '\n  Next:\n' +
        '    machine policy allow -- <command>\n' +
        '    machine status\n' +
        '\nTo start machine at login run: machine startup enable\n',
    );
  });

  it('the relay did not carry the allow list choice and the admin key copy is audited with a warning: two lines, said once', () => {
    const text = enrolledScreen({ ...base, relayLacksPolicyMode: 'admin', adminKeyCopyWarning: 'audit line not written' });
    expect(text).toContain('  Allow list   managed by the network (policy mode admin)\n  [warn] the relay did not carry it, so the admin sees "not declared" on the candidacy: tell them you chose admin\n');
    expect(text).toContain('\n[warn] audit line not written\n');
  });
});

describe('setup (relay-free): done screen', () => {
  it('the new network, then the commands on their own lines', () => {
    expect(setupDoneScreen({ name: 'desktop', uuid: UUID })).toBe(
      `[ok] this machine is the first of a new network, with NO relay (relay-free): "desktop" (${UUID})\n` +
        '\n  Next:\n' +
        '    machine admin invite                         here, to add a machine (the daemon must run)\n' +
        '    machine join --via <host:port>               on the new machine\n' +
        '    machine admin allow <machine> -- <command>   allow a command\n',
    );
  });
});
