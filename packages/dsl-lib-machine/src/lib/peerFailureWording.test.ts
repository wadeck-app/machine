import { describe, expect, it } from 'vitest';
import { joinNames, noteWarning, peerFailureGroups } from './peerFailureWording.js';

// One short plain sentence per cause, naming the machines and what it means for the person; every address, port, timeout, HTTP route and command is in `details`, once.

const UNREACHABLE = 'cannot reach thinkcentre: cannot connect to "thinkcentre": 192.0.2.10:7411 no answer, 198.51.100.20:7411 refused (each 3 s); see: machine peer connect thinkcentre --show';
const NO_ADDRESS = 'cannot reach laptop: no address known; run `machine peer connect laptop --address <host:port>`';
const OLD = 'the peer is too old to list its requests without the admin key (it does not know the requests-peek message): update it with `machine cli update` on that machine, or unlock the admin key to list them with a signed request';
const NO_KEY = 'laptop does not list you as a recipient of its request notices: add this machine with `machine admin notify-to <machines>` on the admin machine, or unlock the admin key';
const HTTP = 'POST /api/modules/machine/requests/remote answered 500 Internal Server Error with no JSON body. app-core or the module backend may be restarting or down: retry in a few seconds.';
// What a line may never hold: a command, a flag, an address with its port, a route, a number of seconds.
const TECHNICAL = /`|--\w|\d+\.\d+\.\d+\.\d+|:\d{2,5}\b|POST |GET |\b\d+ s\b|machine (peer|cli|admin)/;

describe('joinNames', () => {
  it('names up to the limit, then counts', () => {
    expect(joinNames(['a'])).toBe('a');
    expect(joinNames(['a', 'b'])).toBe('a and b');
    expect(joinNames(['a', 'b', 'c'])).toBe('a, b and c');
    expect(joinNames(['a', 'b', 'c', 'd'], 3)).toBe('4 machines');
    expect(joinNames(['a', 'b', 'c', 'd'])).toBe('a, b, c and d');
  });
});

describe('peerFailureGroups: the line of each cause', () => {
  it.each([
    ['unreachable', UNREACHABLE, 'thinkcentre is unreachable: its requests are not shown.', 'retry'],
    ['no address', NO_ADDRESS.replace('laptop', 'thinkcentre'), 'thinkcentre is unreachable: its requests are not shown.', 'retry'],
    ['too old', OLD, 'thinkcentre needs an update: its requests are not shown.', 'retry'],
    ['not a recipient', NO_KEY, 'thinkcentre asks for the admin key: its requests are not shown.', 'unlock'],
    ['module backend', HTTP, 'thinkcentre could not be read right now: its requests are not shown.', 'retry'],
    ['anything else', 'boom', 'thinkcentre could not be read: its requests are not shown.', 'retry'],
  ])('%s: one short sentence, no technical word, the whole message in the details', (_name, message, line, action) => {
    const [g, ...rest] = peerFailureGroups([{ name: 'thinkcentre', message }]);
    expect(rest).toEqual([]);
    expect(g?.line).toBe(line);
    expect(g?.line).not.toMatch(TECHNICAL);
    expect(g?.action).toBe(action);
    expect(g?.details).toBe(message);
  });

  it('several machines with the same cause: one line naming them all, one details line per machine', () => {
    const groups = peerFailureGroups([
      { name: 'thinkcentre', message: UNREACHABLE },
      { name: 'mac-m2', message: UNREACHABLE.replace(/thinkcentre/g, 'mac-m2') },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.line).toBe('thinkcentre and mac-m2 are unreachable: their requests are not shown.');
    expect(groups[0]?.details.split('\n')).toEqual([`thinkcentre: ${UNREACHABLE}`, `mac-m2: ${UNREACHABLE.replace(/thinkcentre/g, 'mac-m2')}`]);
  });

  it('the same message for several machines is told once in the details', () => {
    const [g] = peerFailureGroups([{ name: 'a', message: HTTP }, { name: 'b', message: HTTP }]);
    expect(g?.line).toBe('a and b could not be read right now: their requests are not shown.');
    expect(g?.details).toBe(HTTP);
  });

  it('different causes stay one line each, in the order they came', () => {
    const groups = peerFailureGroups([{ name: 'a', message: UNREACHABLE }, { name: 'b', message: OLD }]);
    expect(groups.map((g) => g.line)).toEqual(['a is unreachable: its requests are not shown.', 'b needs an update: its requests are not shown.']);
  });

  it('an unknown message is never hidden: the line says it could not be read and the details hold it', () => {
    const [g] = peerFailureGroups([{ name: 'a', message: 'something odd at 10.0.0.1:99' }]);
    expect(g?.line).not.toMatch(TECHNICAL);
    expect(g?.details).toBe('something odd at 10.0.0.1:99');
  });
});

describe('noteWarning: what a machine says about its own list', () => {
  it('a short plain note stays as the line, named by its machine', () => {
    expect(noteWarning('thinkcentre', 'Showing 100 of 130 pending requests (the newest).')).toEqual({ line: 'thinkcentre: Showing 100 of 130 pending requests (the newest).' });
  });

  it.each([
    ['a path', 'usage.json is corrupt (not valid JSON at /home/u/.config/machine/usage.json)'],
    ['a command', 'update it with `machine cli update`'],
    ['a long text', 'x '.repeat(60)],
  ])('%s: one line naming the machine, the whole text in the details', (_name, note) => {
    expect(noteWarning('thinkcentre', note)).toEqual({ line: 'thinkcentre reports a problem with its list.', details: note });
  });
});
