import { describe, expect, it } from 'vitest';
import { alreadyJoinedFailure, deviceLoginLines, enrolledDetails, enrolledScreen, joinedLine, postedNext, setupDoneScreen, shortCopyText } from './joinScreens.js';

// The screens of `machine join` and `machine setup`, text for text, with their line budgets. Pure functions: no daemon, no port, no relay, no terminal.

const UUID = '3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';
const PEER = '4f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5c';
const PEER2 = '5f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5d';
const base = { name: 'laptop', uuid: UUID, adminKeyId: 'abcd1234', peers: [], isAdminMachine: false, allowMode: 'admin' as const, relayUrl: 'https://relay.example' };
const lines = (text: string): number => text.split('\n').length - 1;

describe('join: candidacy posted', () => {
  it('one block: what to run on the admin machine, then here', () => {
    expect(postedNext()).toBe('\n  Next:\n    machine admin approve   on the admin machine\n    machine join --resume   here, once it is approved\n');
  });
});

describe('join: already in a network (MACH-112)', () => {
  it('a machine that joined a relay: the cause on one line, the fix on the next, nothing else', () => {
    expect(alreadyJoinedFailure({ relayUrl: 'https://relay.example', waiting: false })).toEqual({
      cause: 'this machine already joined the network of https://relay.example',
      fix: '`machine status` shows its state; `machine join --force` joins again and replaces the saved relay token',
    });
  });
  it('an enrollment that waits for the admin: the fix is --resume', () => {
    expect(alreadyJoinedFailure({ relayUrl: 'https://relay.example', waiting: true })).toEqual({
      cause: 'this machine already joined https://relay.example and its enrollment is waiting for the admin',
      fix: '`machine join --resume` keeps waiting (the admin runs `machine admin approve`); `machine join --force` starts over and replaces the saved relay token',
    });
  });
  it('a machine enrolled without a relay (no relay address)', () => {
    expect(alreadyJoinedFailure({ waiting: false })).toEqual({
      cause: 'this machine is already enrolled in a network',
      fix: '`machine status` shows its state; `machine join --force` joins again',
    });
  });
});

describe('join: the relay login screen', () => {
  it('code and page on their own lines, one instruction line (no title under a step header)', () => {
    expect(deviceLoginLines({ userCode: 'BCDF-GH23', verificationUrl: 'https://relay.example/device?code=BCDF-GH23', minutes: 5, titled: false })).toBe(
      '  Code   BCDF-GH23\n  Page   https://relay.example/device?code=BCDF-GH23\nApprove it in the relay console (compare the code and the source address). Waiting up to 5 min, Ctrl-C stops.\n',
    );
  });
  it('titled when no step header names it', () => {
    expect(deviceLoginLines({ userCode: 'BCDF-GH23', verificationUrl: 'https://relay.example/device?code=BCDF-GH23', minutes: 5, titled: true })).toBe(
      'Relay login:\n  Code   BCDF-GH23\n  Page   https://relay.example/device?code=BCDF-GH23\nApprove it in the relay console (compare the code and the source address). Waiting up to 5 min, Ctrl-C stops.\n',
    );
  });
});

describe('join: the line after the login', () => {
  it('this machine approves itself: nothing but the token, the enrollment line follows', () => {
    expect(joinedLine({ relayUrl: 'https://relay.example', name: 'desktop', label: 'desktop', resumed: false, selfApproves: true, expiry: 'expires in 15 min' })).toBe('');
  });
  it('another machine approves: one line with the relay, the name and the expiry', () => {
    expect(joinedLine({ relayUrl: 'https://relay.example', name: 'laptop', label: 'laptop', resumed: false, selfApproves: false, expiry: 'expires in 15 min' })).toBe(
      '[ok] joined https://relay.example as "laptop"; candidacy posted, it expires in 15 min\n',
    );
    expect(joinedLine({ relayUrl: 'https://relay.example', name: 'laptop', label: 'laptop', resumed: true, selfApproves: false, expiry: 'expires in 3 min' })).toBe(
      '[ok] resuming on https://relay.example as "laptop"; candidacy posted, it expires in 3 min\n',
    );
  });
});

describe('join: enrolled summary', () => {
  it('a non admin machine, admin manages the allow list, one peer: two lines of facts, one Next block (9 lines at most)', () => {
    const text = enrolledScreen({ ...base, peers: [{ name: 'desk', uuid: PEER }] });
    expect(text).toBe(
      '[ok] enrolled "laptop": peers desk; allow list managed by the network\n' +
        '\n  Next:\n' +
        '    machine admin allow <this machine> -- <command>   on the admin machine\n' +
        '    machine status\n' +
        '    machine startup enable                            at login (optional)\n',
    );
    expect(lines(text)).toBeLessThanOrEqual(6);
  });

  it('several peers: the names on the same line, the long list is cut', () => {
    expect(enrolledScreen({ ...base, peers: [{ name: 'desk', uuid: PEER }, { name: 'nas', uuid: PEER2 }] }).split('\n')[0]).toBe('[ok] enrolled "laptop": peers desk, nas; allow list managed by the network');
    const many = Array.from({ length: 7 }, (_, i) => ({ name: `m${i}`, uuid: PEER }));
    expect(enrolledScreen({ ...base, peers: many }).split('\n')[0]).toBe('[ok] enrolled "laptop": peers m0, m1, m2, m3 and 3 more; allow list managed by the network');
  });

  it('the first machine of the network: what to run on the other machine and here', () => {
    const text = enrolledScreen({ ...base, name: 'desktop', isAdminMachine: true });
    expect(text).toBe(
      '[ok] enrolled "desktop": first machine of the network; allow list managed by the network\n' +
        '\n  Next:\n' +
        '    machine join https://relay.example   on the other machine\n' +
        '    machine admin approve                here\n' +
        '    machine admin allow <machine> -- <command>\n' +
        '    machine startup enable               at login (optional)\n',
    );
    expect(lines(text)).toBeLessThanOrEqual(7);
  });

  it('startup already enabled (--auto-startup): no startup step', () => {
    expect(enrolledScreen({ ...base, startupEnabled: true })).not.toContain('startup');
  });

  it('local allow list with its key, the admin key copy text and a warning about the relay', () => {
    const text = enrolledScreen({ ...base, allowMode: 'local', allowKeyId: 'k1', adminKeyCopyText: '[info] copy text', relayLacksPolicyMode: 'local', startupEnabled: true });
    expect(text).toBe(
      '[ok] enrolled "laptop": no peers yet; allow list managed by this machine (key k1)\n' +
        '[warn] the relay did not carry the allow list choice, so the admin sees "not declared": tell them you chose local\n' +
        '[info] copy text\n' +
        '\n  Next:\n' +
        '    machine policy allow -- <command>\n' +
        '    machine status\n',
    );
  });

  it('the admin key copy is audited with a warning', () => {
    expect(enrolledScreen({ ...base, adminKeyCopyWarning: 'audit line not written', startupEnabled: true })).toContain('\n[warn] audit line not written\n');
  });

  it('the facts the screen leaves out go to the log: uuid, admin key, peers with their uuid, the address joined through', () => {
    expect(enrolledDetails({ ...base, peers: [{ name: 'desk', uuid: PEER }], via: '192.168.1.220:47921' })).toEqual([
      `enrolled: machine ${UUID}, admin key abcd1234`,
      `enrolled: peer desk (${PEER})`,
      'enrolled: joined via 192.168.1.220:47921',
    ]);
  });
});

describe('join: the admin key copy line', () => {
  it('stored: one short line, the path is a fact for the log; any warning keeps its own text', () => {
    expect(shortCopyText({ state: 'stored', text: '[ok] encrypted admin key stored: /cfg/secrets/admin.key.json (the admin passphrase was not asked and never travelled; it opens this file)' })).toBe(
      '[ok] encrypted admin key copy stored (the admin passphrase never travelled; it opens it)',
    );
    expect(shortCopyText({ state: 'absent', text: '[warn] no encrypted admin key was received' })).toBe('[warn] no encrypted admin key was received');
    expect(shortCopyText({ state: 'already-here', text: '' })).toBe('');
  });
});

describe('setup (relay-free): done screen', () => {
  it('the new network, then the commands on their own lines', () => {
    expect(setupDoneScreen({ name: 'desktop', uuid: UUID })).toBe(
      '[ok] "desktop" is the first machine of a new network (no relay)\n' +
        '\n  Next:\n' +
        '    machine admin invite                         here, to add a machine (the daemon must run)\n' +
        '    machine join --via <host:port>               on the new machine\n' +
        '    machine admin allow <machine> -- <command>   allow a command\n' +
        '    machine startup enable                       at login (optional)\n',
    );
  });
});
