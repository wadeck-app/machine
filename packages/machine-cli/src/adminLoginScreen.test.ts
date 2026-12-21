import { describe, expect, it } from 'vitest';
import { FULL_ACCESS_WARNING } from './adminAccess.js';
import { deviceLoginScreen } from './adminLoginScreen.js';

const base = { relayUrl: 'https://relay.example', label: 'desk admin', userCode: 'ADMN-7K42', verificationUrl: 'https://relay.example/device', minutes: 5 };

describe('admin login: the console screen', () => {
  it('machine admin: code and page aligned on their own lines, one instruction line', () => {
    expect(deviceLoginScreen({ ...base, access: 'machine-admin', asMachineToken: false })).toBe(
      [
        'Admin login on https://relay.example (MACHINE ADMIN: can approve machines, cannot manage tokens).',
        '',
        '  Code   ADMN-7K42',
        '  Page   https://relay.example/device',
        '',
        'Compare it in the relay console, then approve.',
        'Waiting for the approval (up to 5 min, Ctrl-C stops it and nothing is stored).',
        '',
      ].join('\n'),
    );
  });

  it('setup (the token is also the machine token): the heading says so, the rest is the same', () => {
    expect(deviceLoginScreen({ ...base, access: 'machine-admin', asMachineToken: true }).split('\n')[0]).toBe(
      'Relay login on https://relay.example (MACHINE ADMIN: can approve machines, cannot manage tokens): one confirmation gives this machine its relay token and the admin rights to approve machines.',
    );
  });

  it('full access: the code is typed, the label is checked', () => {
    expect(deviceLoginScreen({ ...base, access: 'full', asMachineToken: false })).toBe(
      [
        'Admin login on https://relay.example (FULL ACCESS: can also manage tokens).',
        '',
        '  Code   ADMN-7K42',
        '  Page   https://relay.example/device',
        '',
        'Type it in the relay console, check the request is named "desk admin", then approve.',
        'Waiting for the approval (up to 5 min, Ctrl-C stops it and nothing is stored).',
        '',
      ].join('\n'),
    );
  });
});

describe('admin login: the full-access warning', () => {
  it('first clause, then the fix as a command on its own line', () => {
    expect(FULL_ACCESS_WARNING).toBe(
      ['[warn] this admin token has FULL ACCESS: it can also manage tokens', '  To replace it with a MACHINE ADMIN token (then revoke this one in the relay console):', '    machine admin login --force'].join('\n'),
    );
  });
});
