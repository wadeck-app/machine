import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, generateSigningKeyPair, keyId } from '@wadeck-app/machine-core';
import type { GuestChannel, PeerSession } from '@wadeck-app/machine-transport';
import { runJoinVia } from './joinVia.js';
import { exportMachineInfo } from './network.js';
import { cliRaw } from './testing.js';

// The screen of `machine join --via`, text for text. NO socket, NO daemon: the channel, the prompt and the output are injected fakes.
// A future paragraph added to this screen fails here.

let root: string;
let c: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-via-screen-'));
  c = join(root, 'c');
  mkdirSync(c);
  const init = await cliRaw(c, ['init', '--name', 'newbox']);
  if (init.code !== 0) {
    throw new Error(init.err);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const host = generateSigningKeyPair();
const fakeChannel = (answers: unknown[]): GuestChannel => {
  const session: PeerSession = { peerPublicKey: host.publicKey, peerId: host.publicKey, send: () => undefined, next: async () => answers.shift(), close: () => undefined };
  return { peerPublicKey: host.publicKey, closed: false, prove: async () => session, close: () => undefined };
};

describe('machine join --via: exact screen', () => {
  it('connected, the fingerprint on its own line, the PIN prompt, then the own fingerprint and what to run; nothing else', async () => {
    const out: string[] = [];
    const prompts: string[] = [];
    const run = runJoinVia(c, {
      address: { host: '192.168.1.220', port: 47921 },
      prompt: async (label) => (prompts.push(label), '4821'),
      ask: async () => {
        throw new Error('no question may be asked');
      },
      say: (t) => out.push(t),
      timeoutMs: 15 * 60_000,
      openChannel: async () => fakeChannel([{ type: 'candidacy-result', status: 'pending' }, { type: 'candidacy-result', status: 'rejected' }]),
    });
    await expect(run).rejects.toThrow(/rejected/);
    const own = formatFullKeyFingerprint(keyId(exportMachineInfo(c).identityPublicKey));
    expect(out.join('')).toBe(
      '\nConnected to 192.168.1.220:47921\n' +
        `  Fingerprint   ${formatFullKeyFingerprint(keyId(host.publicKey))}\n` +
        'Does it read the same on the admin machine? If not, press Ctrl-C.\n' +
        'PIN accepted.\n' +
        `This machine: ${own} (the admin machine shows it too)\n` +
        'Waiting for approval, up to 15 min (Ctrl-C stops). On the admin machine run: machine admin approve\n',
    );
    expect(out.join('').split('\n').length - 1).toBeLessThanOrEqual(7);
    expect(prompts).toEqual(['PIN (4 digits): ']);
  });
});
