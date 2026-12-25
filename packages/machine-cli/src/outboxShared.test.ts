import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAppMessage, generateSigningKeyPair } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { AppMessageOutboxStore } from './appMessageOutbox.js';
import { reloadingOutbox } from './outboxShared.js';

// The CLI (`machine send`) and the daemon (the flusher) write the same app-message-outbox.json: neither may overwrite what the other wrote since it last read.

const a = generateSigningKeyPair();
const b = generateSigningKeyPair();
const T0 = 1_800_000_000;
const msg = (n: string) => buildAppMessage({ origin: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', originPrivateKeyPkcs8: a.privateKeyPkcs8, to: '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345', recipientIdentityPublicKey: b.publicKey, topic: 'task', payload: new TextEncoder().encode(n), now: T0 });

describe('reloadingOutbox', () => {
  it('two handles on one file see each other writes (no lost message)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-outbox-shared-'));
    try {
      const file = join(dir, 'outbox.json');
      const o = { now: () => T0, audit: { write: () => undefined } };
      const one = reloadingOutbox(file, o);
      const two = reloadingOutbox(file, o);
      one.enqueue(msg('1'));
      two.enqueue(msg('2'));
      one.enqueue(msg('3'));
      expect(two.list()).toHaveLength(3);
      expect(new AppMessageOutboxStore(file, o).list()).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
