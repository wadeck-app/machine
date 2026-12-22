import { describe, expect, it } from 'vitest';
import { askFailureText, noAdminKeyText } from './requestsRemoteText.js';

// The words of `machine requests <machine>` when a peer does not answer: cause and fix, exact text.

describe('askFailureText', () => {
  it('a peer that does not answer: the cause as it is, the fix is the ping', () => {
    expect(askFailureText('laptop', 'cannot connect to the peer at 10.0.0.5:47921 (no answer within 3 s)', undefined)).toEqual({
      cause: 'laptop: cannot connect to the peer at 10.0.0.5:47921 (no answer within 3 s)',
      fix: 'check that laptop is on, then run `machine ping laptop`',
    });
  });

  it('a peer too old to know the request: the fix is its update', () => {
    expect(askFailureText('laptop', 'peer-too-old: laptop does not know this request', 'peer-too-old')).toEqual({
      cause: 'laptop: peer-too-old: laptop does not know this request',
      fix: 'run `machine cli update` on laptop, then ask again',
    });
  });

  it('a peer that does not list this machine as a recipient: the fix is notify-to on the admin machine', () => {
    expect(askFailureText('laptop', 'not-a-recipient: this machine is not in the list', 'not-a-recipient').fix).toBe('on the admin machine run `machine admin notify-to` to add this machine, or ask from the admin machine');
  });
});

describe('noAdminKeyText', () => {
  it('one cause and one fix', () => {
    expect(noAdminKeyText()).toEqual({
      cause: 'this machine holds no admin key: it can list the requests of a machine only when that machine lists it as a notice recipient',
      fix: 'run `machine admin notify-to` on the admin machine, or run this command there',
    });
  });
});
