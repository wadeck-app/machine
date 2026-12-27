import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, formatKeyFingerprint, generateSigningKeyPair, keyId, getErrorMessage } from '@wadeck-app/machine-core';
import { ConnectError, type GuestChannel, type PeerSession } from '@wadeck-app/machine-transport';
import { runJoinVia, type JoinViaOptions } from './joinVia.js';
import { cliRaw } from './testing.js';

// `machine join --via`: a wrong PIN, the retry in the same command, Ctrl-C, a host that closes: the screens and the diagnostic log lines, text for text. NO socket, NO daemon, NO terminal: channel, prompt and output are fakes.

let root: string;
let c: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-via-retry-'));
  c = join(root, 'c');
  mkdirSync(c);
  const init = await cliRaw(c, ['init', '--name', 'newbox']);
  if (init.code !== 0) {
    throw new Error(init.err);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const host = generateSigningKeyPair();
const other = generateSigningKeyPair();
const HOST_FP = formatFullKeyFingerprint(keyId(host.publicKey));
const WHERE = '192.168.1.220:47921';
const HEADER = `\nConnected to ${WHERE}\n  Fingerprint   ${HOST_FP}\nDoes it read the same on the admin machine? If not, press Ctrl-C.\n`;
const WRONG = (n: number): string => `Wrong PIN (attempt ${n} of 3). Check the PIN shown on the other machine.\n`;
const CONNECT_OK = `connect ${WHERE}: ok`;
const NO = (n: number): string => `host answered: no (auth-closed), the connection ended: wrong PIN, window closed or slot taken (attempt ${n} of 3)`;

const session = (answers: unknown[]): PeerSession => ({ peerPublicKey: host.publicKey, peerId: host.publicKey, send: () => undefined, next: async () => answers.shift(), close: () => undefined });
const refusing = (): ConnectError => new ConnectError(`${WHERE} closed the connection before answering (connection closed)`, 'auth-closed');
/** A channel whose proofs are answered in order: an Error rejects, a session is the accepted proof. */
const channel = (proofs: Array<Error | PeerSession>, over: { key?: string; closed?: boolean } = {}): GuestChannel & { proofs: number } => {
  const ch = {
    proofs: 0,
    peerPublicKey: over.key ?? host.publicKey,
    closed: over.closed ?? false,
    prove: async () => {
      ch.proofs += 1;
      const next = proofs.shift() as Error | PeerSession;
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
    close: () => undefined,
  };
  return ch as unknown as GuestChannel & { proofs: number };
};

async function run(channels: Array<GuestChannel | Error>, typed: string[], over: Partial<JoinViaOptions> = {}) {
  const said: string[] = [];
  const logged: string[] = [];
  const prompts: string[] = [];
  const queue = [...channels];
  let opened = 0;
  const result = await runJoinVia(c, {
    address: { host: '192.168.1.220', port: 47921 },
    prompt: async (label) => (prompts.push(label), typed.shift() as string),
    ask: async () => {
      throw new Error('no question may be asked');
    },
    say: (t) => said.push(t),
    log: (l) => logged.push(l),
    timeoutMs: 15 * 60_000,
    openChannel: async () => {
      opened += 1;
      const next = queue.shift() as GuestChannel | Error;
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
    ...over,
  }).then(
    () => new Error('joined'),
    (e: Error) => e,
  );
  return { error: result, said: said.join(''), logged, prompts, opened };
}

describe('a wrong PIN is retyped in the same command', () => {
  it('one wrong PIN, then the right one: one short message, a new connection to the same key, and the join goes on', async () => {
    const first = channel([refusing()]);
    const second = channel([session([{ type: 'candidacy-result', status: 'rejected' }])]);
    const r = await run([first, second], ['1111', '4821']);
    expect(getErrorMessage(r.error)).toMatch(/rejected/);
    expect(r.said).toBe(`${HEADER}${WRONG(1)}PIN accepted.\n`);
    expect(r.prompts).toEqual(['PIN (4 digits): ', 'PIN (4 digits): ']);
    expect(r.opened).toBe(2);
    expect(first.proofs).toBe(1);
    expect(second.proofs).toBe(1);
    expect(r.logged).toEqual([
      CONNECT_OK,
      `fingerprint presented: ${HOST_FP}`,
      'PIN typed: 4 characters, parse ok',
      'proof sent (attempt 1 of 3)',
      NO(1),
      CONNECT_OK,
      'PIN typed: 4 characters, parse ok',
      'proof sent (attempt 2 of 3)',
      'host answered: proof accepted',
      'candidacy sent',
      'host answered: candidacy rejected',
    ]);
  });

  it('three wrong PINs: two retries, then a short message and the command ends telling to run invite again', async () => {
    const r = await run([channel([refusing()]), channel([refusing()]), channel([refusing()])], ['1111', '2222', '3333']);
    expect(r.said).toBe(`${HEADER}${WRONG(1)}${WRONG(2)}Wrong PIN (attempt 3 of 3). The other machine closes its window after 3 wrong PINs.\n`);
    expect(getErrorMessage(r.error)).toBe('3 wrong PINs: nothing was enrolled. Run `machine admin invite` on the machine of the network for a new PIN, then `machine join` here again');
    expect(r.opened).toBe(3);
    expect(r.logged.filter((l) => l.startsWith('proof sent'))).toEqual(['proof sent (attempt 1 of 3)', 'proof sent (attempt 2 of 3)', 'proof sent (attempt 3 of 3)']);
  });

  it('the PIN is in no output and no log line: the log has its length only', async () => {
    const r = await run([channel([refusing()]), channel([session([{ type: 'candidacy-result', status: 'rejected' }])])], ['1111', '4821']);
    for (const text of [r.said, ...r.logged]) {
      expect(text).not.toMatch(/(?<![0-9])1111(?![0-9])/);
      expect(text).not.toMatch(/(?<![0-9])4821(?![0-9])/);
    }
  });

  it('a malformed PIN is asked again at once without touching the other machine, and counts no wrong proof', async () => {
    const ch = channel([session([{ type: 'candidacy-result', status: 'rejected' }])]);
    const r = await run([ch], ['48x1', ' 4821 ']);
    expect(r.said).toBe(`${HEADER}The PIN has 4 digits. Type it again.\nPIN accepted.\n`);
    expect(ch.proofs).toBe(1);
    expect(r.logged).toContain('PIN typed: 4 characters, parse refused');
    expect(r.logged).toContain('proof sent (attempt 1 of 3)');
  });

  it('three malformed PINs end the command with the rule of the PIN, never repeating what was typed', async () => {
    const r = await run([channel([])], ['a', 'b', 'c']);
    expect(getErrorMessage(r.error)).toMatch(/^the PIN has exactly 4 digits and nothing else; what was typed is not that\./);
    expect(getErrorMessage(r.error)).not.toMatch(/\bc\b: /);
  });

  it('the second connection presents ANOTHER key: aborted, the PIN is not sent to it', async () => {
    const impostor = channel([session([])], { key: other.publicKey });
    const r = await run([channel([refusing()]), impostor], ['1111', '4821']);
    expect(getErrorMessage(r.error)).toBe(`${WHERE} presented another key on the second connection than on the first (${formatKeyFingerprint(keyId(other.publicKey))} instead of ${formatKeyFingerprint(keyId(host.publicKey))}): something else answers at this address. Nothing more was sent. run \`machine admin invite\` again on the machine of the network if its window is gone, then \`machine join\` here again`);
    expect(impostor.proofs).toBe(0);
  });

  it('the other machine cannot be reached again after a wrong PIN: the cause and the fix, no loop', async () => {
    const r = await run([channel([refusing()]), new ConnectError('cannot reach 192.168.1.220:47921: connect ECONNREFUSED', 'refused', 'ECONNREFUSED')], ['1111', '4821']);
    expect(getErrorMessage(r.error)).toMatch(/^cannot reconnect to 192\.168\.1\.220:47921 to type the PIN again \(.*ECONNREFUSED.*\): its window may be closed\. run `machine admin invite` again/);
    expect(r.said).toBe(`${HEADER}${WRONG(1)}`);
    expect(r.logged).toContain('connect 192.168.1.220:47921: failed (refused): cannot reach 192.168.1.220:47921: connect ECONNREFUSED');
  });
});

describe('a host that closed the idle connection, Ctrl-C, a prompt that cannot read', () => {
  it('the connection was closed by the other machine while the PIN was typed: no proof is sent, the window is named', async () => {
    const ch = channel([], { closed: true });
    const r = await run([ch], ['4821']);
    expect(getErrorMessage(r.error)).toBe(`${WHERE} closed the connection while the PIN was being typed: its window was closed or has run out (a PIN lives 15 minutes at most), or the machine stopped. Nothing was sent: run \`machine admin invite\` again on the machine of the network if its window is gone, then \`machine join\` here again`);
    expect(ch.proofs).toBe(0);
    expect(r.logged).toContain('channel closed by the other machine before the proof was sent');
  });

  it('Ctrl-C at the PIN prompt: nothing was sent, the connection is closed, the log says so', async () => {
    const controller = new AbortController();
    const ch = channel([]);
    let closedByUs = false;
    ch.close = () => {
      closedByUs = true;
    };
    const done = run([ch], [], { prompt: () => new Promise<string>(() => undefined), signal: controller.signal });
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    const r = await done;
    expect(getErrorMessage(r.error)).toMatch(/^interrupted: nothing was sent\./);
    expect(closedByUs).toBe(true);
    expect(ch.proofs).toBe(0);
    expect(r.logged.at(-1)).toMatch(/^PIN prompt ended: interrupted: nothing was sent\./);
  });

  it('the other machine cannot be reached: the cause is logged with its kind, the person reads the way out', async () => {
    const r = await run([new ConnectError('cannot reach 192.168.1.220:47921: connect EHOSTUNREACH', 'unreachable', 'EHOSTUNREACH')], []);
    expect(getErrorMessage(r.error)).toMatch(/must reach 192\.168\.1\.220:47921 directly/);
    expect(r.logged).toEqual(['connect 192.168.1.220:47921: failed (unreachable): cannot reach 192.168.1.220:47921: connect EHOSTUNREACH']);
  });

  it('an announced fingerprint that differs: logged with both values, nothing sent', async () => {
    const ch = channel([]);
    const r = await run([ch], [], { announcedFingerprint: 'DEAD-BEEF' });
    expect(getErrorMessage(r.error)).toMatch(/not the one announced/);
    expect(r.logged).toEqual([CONNECT_OK, `fingerprint presented ${formatKeyFingerprint(keyId(host.publicKey))} differs from the announced one DEAD-BEEF: aborted, nothing sent`]);
    expect(ch.proofs).toBe(0);
  });
});
