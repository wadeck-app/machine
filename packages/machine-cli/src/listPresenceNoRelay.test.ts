import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ListAnswer } from './commands.js';
import { readMachine } from './identity.js';
import { addRelayView, relayLines } from './listPresence.js';
import { commitRecords } from './peerAddresses.js';
import { provision } from './testing.js';

// R-A: `machine list` with NO relay configured still shows the remembered addresses (source last-known) and says why there is no presence.

let root: string;
let a: string;
let b: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-list-norelay-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const answer = (): ListAnswer => ({ peers: [{ uuid: readMachine(b).uuid, name: 'laptop' }] }) as unknown as ListAnswer;
const now = Math.floor(Date.now() / 1000);

describe('addRelayView without a relay (R-A)', () => {
  it('nothing remembered: the answer is unchanged', async () => {
    const view = await addRelayView(a, answer(), now);
    expect(view.peers[0]).not.toHaveProperty('relay');
    expect(view.relayWarning).toBeUndefined();
  });

  it('a remembered record: last-known addresses, no online flag, and the line says no relay is configured', async () => {
    commitRecords(a, { [readMachine(b).uuid]: { seq: 4, signature: 'sig', addresses: [{ host: '192.168.1.20', port: 47921 }], issuedAt: now - 60, seenAt: now - 30 } });
    const view = await addRelayView(a, answer(), now);
    const relay = view.peers[0]?.relay;
    expect(relay).toMatchObject({ source: 'last-known', seq: 4, addresses: [{ host: '192.168.1.20', port: 47921 }] });
    expect(relay?.online).toBeUndefined();
    const text = relayLines(relay, now).join('\n');
    expect(text).toMatch(/no relay is configured/);
    expect(text).toMatch(/192\.168\.1\.20:47921/);
  });
});
