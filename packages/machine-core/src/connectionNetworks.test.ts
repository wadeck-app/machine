import { describe, expect, it } from 'vitest';
import { DEFAULT_NETWORK, connectionsFileName, knownNetworks, networkNameProblem, networkOfFileName, unknownNetworkMessage } from './connectionNetworks.js';

describe('network names (they become file names: strict)', () => {
  it.each(['home', 'vissigen', 'a', 'office-2', '0abc', 'x'.repeat(24), 'default'])('accepts %j', (name) => {
    expect(networkNameProblem(name)).toBeUndefined();
  });

  it.each(['', 'Home', 'a b', '../x', 'a/b', 'a\\b', 'a.b', '-home', 'home-', 'a--b', 'x'.repeat(25), 'caf\u00e9', 'con.', 'a\u0000b'])('refuses %j, naming the rule', (name) => {
    expect(networkNameProblem(name)).toMatch(/network name.*1 to 24 lowercase letters, digits/);
  });
});

describe('file of a network', () => {
  it('the default network is connections.json (a file written before networks existed stays valid)', () => {
    expect(connectionsFileName(DEFAULT_NETWORK)).toBe('connections.json');
  });

  it('another network is connections-<name>.json', () => {
    expect(connectionsFileName('vissigen')).toBe('connections-vissigen.json');
  });

  it('refuses an invalid name instead of building a path from it', () => {
    expect(() => connectionsFileName('../etc')).toThrow(/network name/);
  });

  it('maps a file name back to its network, or to nothing', () => {
    expect(networkOfFileName('connections.json')).toBe('default');
    expect(networkOfFileName('connections-home.json')).toBe('home');
    expect(networkOfFileName('connections-Home.json')).toBeUndefined();
    expect(networkOfFileName('connections-default.json')).toBeUndefined();
    expect(networkOfFileName('connections-.json')).toBeUndefined();
    expect(networkOfFileName('connections-home.json.bak')).toBeUndefined();
    expect(networkOfFileName('policy.json')).toBeUndefined();
  });
});

describe('known networks', () => {
  it('default is always known (no file = no settings), the others come from the files, sorted', () => {
    expect(knownNetworks([])).toEqual(['default']);
    expect(knownNetworks(['connections-vissigen.json', 'policy.json', 'connections.json', 'connections-home.json'])).toEqual(['default', 'home', 'vissigen']);
  });
});

describe('unknownNetworkMessage', () => {
  it('names the cause, the known networks and the command that creates one', () => {
    expect(unknownNetworkMessage('office', ['default', 'home'])).toBe(
      'unknown network "office" (known: default, home): pick one of them, or create it with `machine peer connect <machine> --network office --address <host:port>`',
    );
  });
});
