import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectionsFile } from './connectionsStore.js';
import { readMachine } from './identity.js';
import { cli, provision } from './testing.js';

// One connections file per named network, ONE active (decision 198, MACH-163). A = "desktop" (the caller), B = "laptop" (the peer).
// The user's networks: "vissigen" (parents' home) and "home".

let root: string;
let a: string;
let b: string;
let laptop: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-netsets-'));
  a = join(root, 'a');
  b = join(root, 'b');
  await provision(root, a, b, []);
  laptop = readMachine(b).uuid;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const HOME = '192.168.1.40:47921';
const VISSIGEN = '172.22.22.127:47921';
const file = (name: string): string => join(a, name);
const text = (name: string): string => readFileSync(file(name), 'utf8');
const connect = (args: string[]) => cli(a, ['peer', 'connect', 'laptop', ...args]);
const network = (args: string[]) => cli(a, ['network', ...args]);
const pinnedIn = (name: string): unknown => (JSON.parse(text(name)) as { peers: Record<string, { addresses?: unknown }> }).peers[laptop]?.addresses;

describe('machine peer connect --network <name>', () => {
  it('writes a complete connections file for that network and touches nothing else', async () => {
    const r = await connect(['--network', 'vissigen', '--address', VISSIGEN, '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    expect(r.code).toBe(0);
    expect(pinnedIn('connections-vissigen.json')).toEqual([{ host: '172.22.22.127', port: 47921 }]);
    expect(JSON.parse(text('connections-vissigen.json')).peers[laptop].wake.mac).toBe('aa:bb:cc:dd:ee:01');
    expect(existsSync(file('connections.json'))).toBe(false);
    expect(existsSync(file('active-network.json'))).toBe(false);
    expect(r.err).toMatch(/\[info\] network "vissigen" created \(connections-vissigen\.json\); it is not the active one: `machine network use vissigen` switches/);
    expect(r.out).toContain(file('connections-vissigen.json'));
  });

  it('without --network the active network is written (the default one: connections.json, as before networks existed)', async () => {
    expect((await connect(['--address', HOME])).code).toBe(0);
    expect(pinnedIn('connections.json')).toEqual([{ host: '192.168.1.40', port: 47921 }]);
  });

  it('without --network and an active network "vissigen": its file is written', async () => {
    await connect(['--network', 'vissigen', '--address', VISSIGEN]);
    await network(['use', 'vissigen']);
    await connect(['--address', '172.22.22.128:47921']);
    expect(pinnedIn('connections-vissigen.json')).toEqual([{ host: '172.22.22.128', port: 47921 }]);
    expect(existsSync(file('connections.json'))).toBe(false);
  });

  it.each(['../x', 'Vissigen', 'a b', 'a/b', 'a.b', '', 'x'.repeat(25)])('refuses the name %j before writing anything', async (name) => {
    const r = await connect(['--network', name, '--address', HOME]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--network: invalid network name.*1 to 24 lowercase letters, digits/);
    expect(existsSync(file('connections.json'))).toBe(false);
  });

  it('--show and --remove act on the named network', async () => {
    await connect(['--network', 'vissigen', '--address', VISSIGEN]);
    const shown = await connect(['--network', 'vissigen', '--show']);
    expect(shown.out).toContain('172.22.22.127:47921');
    expect(shown.out).toContain('connections-vissigen.json');
    expect((await connect(['--show'])).out).toMatch(/no connection settings/);
    expect((await connect(['--network', 'vissigen', '--remove'])).code).toBe(0);
    expect(JSON.parse(text('connections-vissigen.json')).peers).toEqual({});
  });

  it('--show of a network that does not exist does not create it', async () => {
    const r = await connect(['--network', 'home', '--show']);
    expect(r.code).toBe(0);
    expect(existsSync(file('connections-home.json'))).toBe(false);
  });

  it('--network outside `machine peer connect` is refused', async () => {
    const r = await cli(a, ['ping', 'laptop', '--network', 'home']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--network only applies to `machine peer connect/);
  });
});

describe('machine network use / list / copy', () => {
  beforeEach(async () => {
    await connect(['--network', 'vissigen', '--address', VISSIGEN]);
    await connect(['--network', 'home', '--address', HOME]);
  });

  it('use switches the one parameter and deletes or rewrites no file', async () => {
    const before = { v: text('connections-vissigen.json'), h: text('connections-home.json') };
    const r = await network(['use', 'vissigen']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\[ok\] active network: vissigen \(was default\); no file was changed/);
    expect(JSON.parse(text('active-network.json'))).toEqual({ v: 1, network: 'vissigen' });
    expect({ v: text('connections-vissigen.json'), h: text('connections-home.json') }).toEqual(before);
    await network(['use', 'home']);
    expect(text('connections-vissigen.json')).toBe(before.v);
  });

  it('use of an unknown name fails with the known networks and the way to create one', async () => {
    const r = await network(['use', 'office']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown network "office" \(known: default, home, vissigen\).*machine peer connect <machine> --network office --address <host:port>/);
    expect(existsSync(file('active-network.json'))).toBe(false);
  });

  it('use default is always possible (no file needed)', async () => {
    await network(['use', 'home']);
    const r = await network(['use', 'default']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/active network: default \(was home\)/);
  });

  it('consumers read ONLY the active network: wake-info follows the switch', async () => {
    await network(['use', 'vissigen']);
    const v = await cli(a, ['wake-info', 'laptop']);
    expect(v.out).toContain(VISSIGEN);
    expect(v.out).not.toContain(HOME);
    await network(['use', 'home']);
    const h = await cli(a, ['wake-info', 'laptop']);
    expect(h.out).toContain(HOME);
    expect(h.out).not.toContain(VISSIGEN);
  });

  it('list shows every network with its file, the active one marked, and the peers it pins', async () => {
    await network(['use', 'home']);
    const r = await network(['list']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^ {2}default +connections\.json +\(no file: nothing pinned\)$/m);
    expect(r.out).toMatch(/^\* home +connections-home\.json +laptop 192\.168\.1\.40:47921$/m);
    expect(r.out).toMatch(/^ {2}vissigen +connections-vissigen\.json +laptop 172\.22\.22\.127:47921$/m);
  });

  it('list --json is a document', async () => {
    await network(['use', 'home']);
    const r = JSON.parse((await network(['list', '--json'])).out);
    expect(r.active).toBe('home');
    expect(r.networks.map((n: { name: string }) => n.name)).toEqual(['default', 'home', 'vissigen']);
    expect(r.networks[1]).toMatchObject({ name: 'home', file: file('connections-home.json'), active: true, peers: [{ name: 'laptop', uuid: laptop, addresses: [HOME] }] });
  });

  it('a damaged file of another network is reported on its line, it does not stop the list', async () => {
    writeFileSync(file('connections-home.json'), '{ nope');
    const r = await network(['list']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/home +connections-home\.json +\[warn\] .*not valid JSON/);
  });

  it('copy turns the existing connections.json into a named network without retyping, and keeps the original', async () => {
    writeFileSync(file('connections.json'), JSON.stringify({ v: 1, peers: { [laptop]: { type: 'direct', addresses: [{ host: '172.22.22.127', port: 47921 }] } } }));
    const before = text('connections.json');
    const r = await network(['copy', 'default', 'parents']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\[ok\] network "parents" created from "default".*connections-parents\.json[\s\S]*machine network use parents/);
    expect(text('connections-parents.json')).toBe(before);
    expect(text('connections.json')).toBe(before);
  });

  it('copy never overwrites, and names the missing source with the known networks', async () => {
    const exists = await network(['copy', 'home', 'vissigen']);
    expect(exists.code).toBe(2);
    expect(exists.err).toMatch(/network "vissigen" already exists \(connections-vissigen\.json\).*delete that file by hand/);
    const missing = await network(['copy', 'default', 'x1']);
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/network "default" has no file to copy.*known: default, home, vissigen/);
    const unknown = await network(['copy', 'office', 'x1']);
    expect(unknown.err).toMatch(/unknown network "office"/);
    expect(existsSync(file('connections-x1.json'))).toBe(false);
  });

  it('usage errors', async () => {
    expect((await network([])).code).toBe(2);
    expect((await network(['use'])).err).toMatch(/usage: machine network use <name>/);
    expect((await network(['copy', 'home'])).err).toMatch(/usage: machine network copy <from> <to>/);
    expect((await network(['frob'])).err).toMatch(/unknown subcommand "frob"/);
  });
});

describe('the active network cannot be silently replaced', () => {
  beforeEach(async () => {
    await connect(['--network', 'vissigen', '--address', VISSIGEN]);
  });

  it('the active file is gone: an error naming the known networks and the fix, never another file', async () => {
    await network(['use', 'vissigen']);
    await connect(['--network', 'home', '--address', HOME]);
    rmSync(file('connections-vissigen.json'));
    const r = await cli(a, ['wake-info', 'laptop']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/active network "vissigen" has no file connections-vissigen\.json in .* \(known: default, home\).*machine network use <name>.*machine peer connect <machine> --network vissigen --address/);
  });

  it('a corrupt active-network.json stops with the path and the fix', async () => {
    writeFileSync(file('active-network.json'), 'x');
    const r = await cli(a, ['wake-info', 'laptop']);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(file('active-network.json'));
    expect(r.err).toMatch(/machine network use <name>/);
  });

  it('the peer has settings in another network but none in the active one: a [warn] names those networks and the command', async () => {
    await network(['use', 'default']);
    const r = await cli(a, ['wake-info', 'laptop']);
    expect(r.err).toMatch(/\[warn\] "laptop" has no settings in the active network "default" \(it has some in: vissigen\): the relay record is used\. .*machine network use <name>.*machine peer connect laptop --network default --address <host:port>/);
  });

  it('connections.json written before networks existed is the default network and is never rewritten by a read or a switch', async () => {
    const legacy = JSON.stringify({ v: 1, peers: { [laptop]: { type: 'direct', addresses: [{ host: '192.168.1.40', port: 47921 }] } } });
    writeFileSync(connectionsFile(a), legacy);
    await network(['list']);
    await network(['use', 'vissigen']);
    await network(['use', 'default']);
    expect(readFileSync(connectionsFile(a), 'utf8')).toBe(legacy);
    expect((await cli(a, ['wake-info', 'laptop'])).out).toContain(HOME);
  });
});

describe('the existing connections.json is the network "default": never altered, and the user is told', () => {
  const mixed = (): string => JSON.stringify({ v: 1, peers: { [laptop]: { type: 'direct', addresses: [{ host: '172.22.22.127', port: 47921 }, { host: '192.168.1.220', port: 47921 }] } } }, null, 3);

  it('network copy leaves the source identical byte for byte, and says what it did', async () => {
    writeFileSync(file('connections.json'), mixed());
    const before = readFileSync(file('connections.json'));
    const r = await network(['copy', 'default', 'vissigen']);
    expect(r.code).toBe(0);
    expect(readFileSync(file('connections.json')).equals(before)).toBe(true);
    expect(readFileSync(file('connections-vissigen.json')).equals(before)).toBe(true);
    expect(r.out).toMatch(/1 peer with settings, 2 pinned addresses copied to .*connections-vissigen\.json/);
    expect(r.out).toMatch(/"default" \(connections\.json\) was left unchanged/);
    expect(r.out).toMatch(/"vissigen" is NOT active yet.*machine network use vissigen/);
    expect(existsSync(file('active-network.json'))).toBe(false);
  });

  it('one hint line names the pins of "default" in network list and peer connect --show, until another network exists', async () => {
    writeFileSync(file('connections.json'), mixed());
    const hint = /\[info\] your pinned addresses are the network "default"; name it: `machine network copy default <name>`, then `machine network use <name>`/;
    expect((await network(['list'])).err).toMatch(hint);
    expect((await connect(['--show'])).err).toMatch(hint);
    expect((await connect(['--show', '--json'])).err).not.toMatch(hint);
    await network(['copy', 'default', 'vissigen']);
    expect((await network(['list'])).err).not.toMatch(hint);
    expect((await connect(['--show'])).err).not.toMatch(hint);
  });
});
