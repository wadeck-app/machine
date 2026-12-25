import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon } from './daemonEntry.js';
import { connectionsFile } from './connectionsStore.js';
import { readMachine } from './identity.js';
import type { CliLog } from './cliLog.js';
import { cli, provision, storeNetworkAlias } from './testing.js';
import type { WakeSender } from './wakeSender.js';
import { wakeAuditFile } from './wakeAudit.js';

// `machine peer connect` and `machine wake` (decisions 62 and 75): settings, flags over file, validation, the failing cases. A = "desktop" (admin, caller), B = "laptop" (the peer).

let root: string;
let a: string;
let b: string;
let laptop: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-cliwake-'));
  a = join(root, 'a');
  b = join(root, 'b');
  passphrase = await provision(root, a, b, []);
  laptop = readMachine(b).uuid;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const PLATFORM_SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const OTHER_SHELL = PLATFORM_SHELL === 'cmd' ? 'sh' : 'cmd';
const connect = (args: string[]) => cli(a, ['peer', 'connect', ...args]);
/** `machine peer connect` with a fake command log: what the person sees (out, err) and what only the log keeps (details). */
const connectLogged = async (args: string[]) => {
  const details: string[] = [];
  const log: CliLog = { output: () => undefined, detail: (t) => void details.push(t), path: '/cfg/logs/day.ndjson', finish: () => undefined };
  const r = await cli(a, ['peer', 'connect', ...args], undefined, { log });
  return { ...r, details };
};
const lineCount = (text: string): number => text.split('\n').filter((l) => l !== '').length;
const fileOf = (): { v: number; peers: Record<string, Record<string, unknown>> } => JSON.parse(readFileSync(connectionsFile(a), 'utf8')) as never;

describe('machine peer connect <machine> --show', () => {
  it('a peer with no settings: says it is direct with the relay addresses and how to set something', async () => {
    const r = await connect(['laptop', '--show']);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toBe(`laptop (${laptop}): no connection settings: direct, the address comes from the relay record. Pin an address or set up Wake-on-LAN with: machine peer connect laptop --address <host:port> --wake-mac <aa:bb:cc:dd:ee:ff>\n`);
    expect(existsSync(connectionsFile(a))).toBe(false);
  });

  it('prints the effective values with (default) marks for what nobody set, and the flag that changes each', async () => {
    expect((await connect(['laptop', '--address', '192.168.1.40:47921', '--wake-mac', 'AA-BB-CC-DD-EE-01', '--wake-probe', '8'])).code).toBe(0);
    const r = await connect(['laptop', '--show']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      [
        `laptop (${laptop})  ${connectionsFile(a)}`,
        '  type              ping-if-not-reachable-magic-packet',
        '  addresses         192.168.1.40:47921 (pinned: the relay record is not used)',
        `  shell             (default) ${PLATFORM_SHELL}, the platform of this machine: machine peer connect laptop --shell <cmd|ps|bash|sh>`,
        '  wake mac          aa:bb:cc:dd:ee:01',
        '  wake broadcast    (default) the directed broadcast of the local network shared with the peer',
        '  probe window      8 s  --wake-probe: how long the connection is probed after each packet before the next one',
        '  total wait        90 s (default)  --wake-wait: total time to wait for the peer to answer',
        '  max unicast       4 (default)  --wake-max-unicast: unicast packets at most (0 = none)',
        '  max broadcast     4 (default)  --wake-max-broadcast: broadcast packets at most (0 = none)',
        '  connect timeout   3000 ms (default)  --wake-connect-timeout: limit of one probe attempt (connect and handshake; a host that just resumed answers TCP late and TLS later)',
        '  settle            0 s (default)  --wake-settle: pause after the peer answered, before the command (a host whose network answers before its daemon is ready)',
        '  hedge             500 ms (default)  --wake-hedge: the first magic packet is sent when the first connection attempt has not answered after this long, while it continues (0 = off: the packet waits for the attempt to fail)',
        '',
      ].join('\n'),
    );
  });

  it('--json is one document with the entry, the effective values and the defaulted fields', async () => {
    await connect(['laptop', '--wake-mac', 'aa:bb:cc:dd:ee:01', '--wake-wait', '120']);
    const r = await connect(['laptop', '--show', '--json']);
    const doc = JSON.parse(r.out) as { uuid: string; name: string; entry: { type: string; wake: { waitSeconds: number } }; effective: { waitSeconds: number; probeSeconds: number }; defaulted: string[] };
    expect(doc.uuid).toBe(laptop);
    expect(doc.entry.wake.waitSeconds).toBe(120);
    expect(doc.effective).toMatchObject({ waitSeconds: 120, probeSeconds: 5 });
    expect(doc.defaulted).toContain('probeSeconds');
    expect(doc.defaulted).not.toContain('waitSeconds');
  });
});

describe('machine peer connect <machine> (set)', () => {
  it('saves under the uuid, MAC normalised, and prints what it saved with the effective values', async () => {
    const r = await connectLogged(['laptop', '--address', '192.168.1.40:47921', '--wake-mac', 'AA-BB-CC-DD-EE-01']);
    expect(r.code).toBe(0);
    expect(fileOf()).toEqual({
      v: 1,
      peers: { [laptop]: { type: 'ping-if-not-reachable-magic-packet', addresses: [{ host: '192.168.1.40', port: 47921 }], wake: { mac: 'aa:bb:cc:dd:ee:01' } } },
    });
    // One line, not the table of the effective values (--show prints it).
    expect(r.out).toBe('[ok] "laptop": connection settings saved (`machine peer connect laptop --show` lists them)\n');
    // A MAC without a type turns the automatic wake on, and says so on one line.
    expect(r.err).toBe('[info] type set to ping-if-not-reachable-magic-packet: "laptop" is woken when it cannot be reached (keep it off with --type direct)\n');
    expect(lineCount(r.out + r.err)).toBeLessThanOrEqual(2);
  });

  it('several --address are all pinned, in order', async () => {
    await connect(['laptop', '--address', '192.168.1.40:47921', '--address', 'laptop.example.net:47921']);
    expect(fileOf().peers[laptop]).toEqual({ type: 'direct', addresses: [{ host: '192.168.1.40', port: 47921 }, { host: 'laptop.example.net', port: 47921 }] });
  });

  it('a flag overrides the stored value and keeps every other: the file is not rewritten from scratch', async () => {
    await connect(['laptop', '--address', '192.168.1.40:47921', '--wake-mac', 'aa:bb:cc:dd:ee:01', '--wake-probe', '8', '--wake-wait', '120']);
    const r = await connectLogged(['laptop', '--wake-probe', '12', '--wake-settle', '3', '--wake-hedge', '0']);
    expect(r.code).toBe(0);
    expect(fileOf().peers[laptop]).toEqual({
      type: 'ping-if-not-reachable-magic-packet',
      addresses: [{ host: '192.168.1.40', port: 47921 }],
      wake: { mac: 'aa:bb:cc:dd:ee:01', probeSeconds: 12, waitSeconds: 120, settleSeconds: 3, hedgeMs: 0 },
    });
    // The names of what changed are said; the before and after are facts for the log.
    expect(r.out).toBe('[ok] "laptop": connection settings saved (changed: probe window, settle, hedge)\n');
    expect(r.err).toBe('');
    expect(r.details).toEqual(['probe window: 8 s -> 12 s', 'settle: default -> 3 s', 'hedge: default -> 0 ms']);
  });

  it('--type direct keeps the settings but stops the automatic wake', async () => {
    await connect(['laptop', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    await connect(['laptop', '--type', 'direct']);
    expect(fileOf().peers[laptop]).toMatchObject({ type: 'direct', wake: { mac: 'aa:bb:cc:dd:ee:01' } });
  });

  it('an alias and a uuid prefix resolve like everywhere else', async () => {
    await storeNetworkAlias(a, passphrase, 'portable', laptop);
    expect((await connect(['portable', '--wake-mac', 'aa:bb:cc:dd:ee:01'])).code).toBe(0);
    expect(Object.keys(fileOf().peers)).toEqual([laptop]);
    expect((await connect([laptop.slice(0, 8), '--wake-settle', '2'])).code).toBe(0);
  });

  describe('refuses, naming the flag and the allowed range, and writes nothing', () => {
    it.each([
      [['--wake-probe', '0'], /--wake-probe.*probeSeconds must be a whole number from 1 to 60/],
      [['--wake-probe', '61'], /from 1 to 60/],
      [['--wake-wait', '5'], /waitSeconds must be a whole number from 10 to 600/],
      [['--wake-wait', '601'], /from 10 to 600/],
      [['--wake-max-unicast', '9'], /maxUnicast must be a whole number from 0 to 8/],
      [['--wake-max-broadcast', '9'], /maxBroadcast must be a whole number from 0 to 8/],
      [['--wake-max-broadcast', '-1'], /needs a value|maxBroadcast must be/],
      [['--wake-connect-timeout', '50'], /connectTimeoutMs must be a whole number from 200 to 10000/],
      [['--wake-settle', '121'], /settleSeconds must be a whole number from 0 to 120/],
      [['--wake-hedge', '5001'], /hedgeMs must be a whole number from 0 to 5000 ms/],
      [['--wake-probe', 'abc'], /probeSeconds must be a whole number/],
      [['--wake-probe', '2.5'], /probeSeconds must be a whole number/],
      [['--wake-max-unicast', '0', '--wake-max-broadcast', '0'], /no packet would ever be sent/],
      [['--wake-mac', 'not-a-mac'], /invalid MAC address "not-a-mac"/],
      [['--wake-mac', '00:00:00:00:00:00'], /not the address of one network card/],
      [['--wake-broadcast', '255.255.255'], /--wake-broadcast.*IPv4/],
      [['--type', 'ssh-proxy'], /--type must be one of direct, ping-if-not-reachable-magic-packet/],
      [['--address', 'nowhere'], /invalid --address "nowhere"/],
      [['--address', 'http://x:1'], /invalid --address/],
    ])('%j', async (flags, message) => {
      const r = await connect(['laptop', '--wake-mac', 'aa:bb:cc:dd:ee:01', ...(flags as string[])]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(message as RegExp);
      expect(existsSync(connectionsFile(a))).toBe(false);
    });

    it('a timing flag with no MAC configured says to set the MAC first', async () => {
      const r = await connect(['laptop', '--wake-probe', '8']);
      expect(r.code).toBe(2);
      expect(r.err.split('\n').slice(0, 2)).toEqual(['[fail] --wake-probe needs the MAC address of "laptop", and none is configured.', 'Fix: machine peer connect laptop --wake-mac aa:bb:cc:dd:ee:ff --wake-probe 8']);
    });

    it('the automatic type with no MAC says to give one', async () => {
      const r = await connect(['laptop', '--type', 'ping-if-not-reachable-magic-packet']);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/--wake-mac/);
    });

    it('more than 8 addresses', async () => {
      const many = Array.from({ length: 9 }, (_, i) => ['--address', `10.0.0.${i + 1}:47921`]).flat();
      const r = await connect(['laptop', ...many]);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/at most 8/);
    });

    it('nothing to set: lists what can be given', async () => {
      const r = await connect(['laptop', '--verbose']);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/\[fail\] nothing to set\.\nFix: machine peer connect laptop --address <host:port>\n/);
      expect(r.err).toMatch(/\[detail\].*--address.*--wake-mac.*--show.*--remove/s);
    });

    it('--show and --remove with settings, and each other', async () => {
      expect((await connect(['laptop', '--show', '--wake-probe', '5'])).code).toBe(2);
      expect((await connect(['laptop', '--show', '--remove'])).code).toBe(2);
      expect((await connect(['laptop', '--remove', '--address', '1.2.3.4:5'])).code).toBe(2);
    });

    it('an unknown machine is exit 3', async () => {
      const r = await connect(['nobody', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/nobody/);
    });

    it('this machine itself', async () => {
      const r = await connect(['desktop', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/that is this machine/);
    });
  });

  it('a corrupt connections.json stops with the path and the fix, and is not overwritten', async () => {
    writeFileSync(connectionsFile(a), '{ nope');
    const r = await connect(['laptop', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    expect(r.code).toBe(1);
    expect(r.err).toContain(connectionsFile(a));
    expect(r.err).toMatch(/not valid JSON/);
    expect(readFileSync(connectionsFile(a), 'utf8')).toBe('{ nope');
  });

  it('a hand-edited unknown field is refused by every command that reads the file', async () => {
    writeFileSync(connectionsFile(a), JSON.stringify({ v: 1, peers: { [laptop]: { type: 'direct', proxyCommand: 'nc %h %p' } } }));
    const show = await connect(['laptop', '--show']);
    expect(show.code).toBe(1);
    expect(show.err).toMatch(/unknown field "proxyCommand"/);
    const ping = await cli(a, ['ping', 'laptop']);
    expect(ping.code).toBe(1);
    expect(ping.err).toMatch(/unknown field "proxyCommand"/);
  });
});

describe('machine peer connect <machine> --shell (the default shell of a peer)', () => {
  it('stores the shell, shows it in --show and in --json, and keeps the other settings', async () => {
    await connect(['laptop', '--address', '192.168.1.40:47921']);
    const r = await connectLogged(['laptop', '--shell', 'bash']);
    expect(r.code).toBe(0);
    expect(r.out).toBe('[ok] "laptop": connection settings saved (changed: shell)\n');
    expect(fileOf().peers[laptop]).toEqual({ type: 'direct', shell: 'bash', addresses: [{ host: '192.168.1.40', port: 47921 }] });
    expect(r.err).toBe('');
    expect(r.details).toEqual(['shell: none -> bash']);
    const show = await connect(['laptop', '--show']);
    expect(show.out).toContain('  shell             bash (machine run laptop uses it unless --shell is given)');
    const doc = JSON.parse((await connect(['laptop', '--show', '--json'])).out) as { entry: { shell: string }; shell: { effective: string; source: string } };
    expect(doc.entry.shell).toBe('bash');
    expect(doc.shell).toEqual({ effective: 'bash', source: 'peer-default' });
  });

  it('works alone on a peer with no settings (type direct), and a later setting keeps it', async () => {
    expect((await connect(['laptop', '--shell', 'sh'])).code).toBe(0);
    expect(fileOf().peers[laptop]).toEqual({ type: 'direct', shell: 'sh' });
    await connect(['laptop', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    expect(fileOf().peers[laptop]).toMatchObject({ shell: 'sh', wake: { mac: 'aa:bb:cc:dd:ee:01' } });
  });

  it('--no-shell removes only the default shell', async () => {
    await connect(['laptop', '--shell', 'sh', '--address', '192.168.1.40:47921']);
    const r = await connectLogged(['laptop', '--no-shell']);
    expect(r.code).toBe(0);
    expect(fileOf().peers[laptop]).toEqual({ type: 'direct', addresses: [{ host: '192.168.1.40', port: 47921 }] });
    expect(r.out).toBe('[ok] "laptop": connection settings saved (changed: shell)\n');
    expect(r.details).toEqual(['shell: sh -> none']);
  });

  it('--no-shell with no default shell says so and writes nothing', async () => {
    const r = await connect(['laptop', '--no-shell']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\[info\] "laptop" has no default shell: nothing to remove/);
    expect(existsSync(connectionsFile(a))).toBe(false);
  });

  it('--remove forgets the shell with the rest of the settings', async () => {
    await connect(['laptop', '--shell', 'sh']);
    expect((await connect(['laptop', '--remove'])).code).toBe(0);
    expect(fileOf().peers).toEqual({});
  });

  it('refuses an unknown shell, --shell with --no-shell, and --shell with --show or --remove, writing nothing', async () => {
    const unknown = await connect(['laptop', '--shell', 'zsh']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toMatch(/unknown shell "zsh": expected one of cmd, ps, bash, sh/);
    const both = await connect(['laptop', '--shell', 'sh', '--no-shell']);
    expect(both.code).toBe(2);
    expect(both.err).toMatch(/--shell and --no-shell cannot be combined/);
    expect((await connect(['laptop', '--show', '--shell', 'sh'])).code).toBe(2);
    expect((await connect(['laptop', '--remove', '--no-shell'])).code).toBe(2);
    expect(existsSync(connectionsFile(a))).toBe(false);
  });

  it('an invalid shell written by hand in connections.json stops every command that reads the file, naming the field', async () => {
    writeFileSync(connectionsFile(a), JSON.stringify({ v: 1, peers: { [laptop]: { type: 'direct', shell: 'zsh' } } }));
    const r = await connect(['laptop', '--show']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/shell: expected one of cmd, ps, bash, sh, got "zsh"/);
  });

  it('--no-shell is refused outside `machine peer connect`', async () => {
    const r = await cli(a, ['run', 'laptop', '--no-shell', '--', 'echo']);
    expect(r.code === 2 || r.code === 255).toBe(true);
    expect(r.err).toMatch(/--no-shell only applies to `machine peer connect`/);
  });
});

describe('machine peer connect <machine> --remove', () => {
  it('removes the entry, keeps the others', async () => {
    await connect(['laptop', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const r = await connect(['laptop', '--remove']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\[ok\] "laptop": connection settings removed/);
    expect(fileOf().peers).toEqual({});
  });

  it('says so when there was nothing to remove', async () => {
    const r = await connect(['laptop', '--remove']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\[info\] "laptop" has no connection settings: nothing to remove/);
  });
});

describe('flags are accepted only where they mean something', () => {
  it.each([
    [['status', '--wake'], /--wake only applies to `machine run`, `machine batch-allow`, `machine ping` and the `machine admin` commands that send a document to a machine/],
    [['run', 'laptop', '--no-wake', '--wake', '--', 'echo'], /--wake and --no-wake cannot be combined/],
    [['run', 'laptop', '--wake-probe', '5', '--', 'echo'], /--wake-probe only applies to `machine peer connect`/],
    [['ping', '--wake-mac', 'aa:bb:cc:dd:ee:01'], /--wake-mac only applies to `machine peer connect`/],
    [['ping', '--type', 'direct'], /--type only applies to `machine peer connect`/],
    [['ping', '--show'], /--show only applies to `machine peer connect`/],
    [['ping', 'laptop', '--address', '1.2.3.4:5', '--address', '1.2.3.4:6'], /--address can be given only once/],
    [['ping', '--wake'], /--wake applies to `machine ping <machine>`/],
  ])('%j', async (argv, message) => {
    const r = await cli(a, argv as string[]);
    expect(r.code === 2 || r.code === 255).toBe(true);
    expect(r.err).toMatch(message as RegExp);
  });
});

describe('machine peer wake (removed): fails loudly with the new command', () => {
  it('names `machine wake <machine>`, exit 2, sends nothing', async () => {
    const r = await cli(a, ['peer', 'wake', 'laptop']);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/^\[fail\] unknown peer subcommand "wake": it was renamed\.\nFix: machine wake <machine>\nDetails: /);
    expect(existsSync(wakeAuditFile(a))).toBe(false);
  });

  it('`machine peer wake --help` gives the same hint, `machine peer --help` no longer lists it', async () => {
    const h = await cli(a, ['peer', 'wake', '--help']);
    expect(h.code).toBe(2);
    expect(h.err).toMatch(/Fix: machine wake <machine>/);
    const g = await cli(a, ['peer', '--help']);
    expect(g.out).not.toMatch(/peer wake/);
  });
});

describe('machine wake <machine>', () => {
  const fakeSender = (sent: string[]): WakeSender => ({
    send: async (method, _packet, routes) => {
      sent.push(method);
      return { destinations: routes.map((r) => ({ method, to: method === 'unicast' ? (r.unicast[0] as string) : r.broadcast, from: r.localAddress, ok: true })) };
    },
  });
  const noSleep = { sleep: async () => undefined, nowMs: (() => { let t = 0; return () => (t += 1000); })() };
  const wakeCli = (args: string[], wake: object) => cli(a, ['wake', ...args], undefined, { wake } as never);

  it('with no MAC configured: exit 1 with the command that sets it', async () => {
    const r = await wakeCli(['laptop'], {});
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no MAC address is configured for "laptop".*machine peer connect laptop --wake-mac aa:bb:cc:dd:ee:ff/);
  });

  it('a peer that is not on this LAN: nothing is sent, the error says why (exit 1)', async () => {
    await connect(['laptop', '--address', '127.0.0.1:1', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const sent: string[] = [];
    const r = await wakeCli(['laptop'], { sender: fakeSender(sent), interfaces: () => [{ name: 'tun0', address: '10.8.0.5', netmask: '255.255.255.0', internal: false }], simulateFailure: () => 'timeout', ...noSleep });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\[fail\] .*"laptop" is unreachable .*Wake-on-LAN cannot be tried: this machine is not on the same network as laptop/);
    expect(r.err).toMatch(/nothing was sent/);
    expect(sent).toEqual([]);
    expect(existsSync(wakeAuditFile(a))).toBe(false);
  });
});

// MACH-258: `machine wake` and the running daemon share what is known about a machine: after a wake that worked the daemon is told (its reachability is the one the pages and `machine list` read);
// when it cannot be told the output says so, never silently.
describe('machine wake <machine> tells the daemon (MACH-258)', () => {
  const idleTimer = { set: () => 0, clear: () => undefined };
  const stoppers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (stoppers.length > 0) await stoppers.pop()?.();
  });
  const startPeer = async (): Promise<number> => {
    const d = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', inbox: { timer: idleTimer }, log: () => undefined });
    stoppers.push(d.stop);
    await connect(['laptop', '--address', `127.0.0.1:${d.peerPort}`, '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    return d.peerPort;
  };
  const wake = { sender: { send: async () => ({ destinations: [] }) }, interfaces: () => [], sleep: async () => undefined, nowMs: () => 0 };
  const wakeOk = () => cli(a, ['wake', 'laptop'], undefined, { wake, allowLoopbackPeers: true } as never);

  it('no daemon running here: exit 0 and a [warn] that says nothing was refreshed and how to start it', async () => {
    await startPeer();
    const r = await wakeOk();
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/\[warn\] laptop answers.*daemon.*not running.*machine startup enable/s);
  });

  it('a daemon running here is refreshed: the line says so and its reachability lists the machine as direct', async () => {
    await startPeer();
    const mine = await startMachineDaemon(a, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', inbox: { timer: idleTimer }, log: () => undefined, notices: { allowLocal: true } } as never);
    stoppers.push(mine.stop);
    const r = await wakeOk();
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/\[ok\] the daemon of this machine now knows laptop as reachable/);
    const listed = await cli(a, ['list', '--json']);
    expect(listed.out).toMatch(/direct/);
  });
});
