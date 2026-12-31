import { generateSigningKeyPair, MemoryCounterStore, MemoryDecidedStore, MemoryVoterStore } from '@wadeck-app/machine-core';
import { createLogService } from './logService.js';
import { DEFAULT_LOG_SETTINGS } from './logSettings.js';
import { MemoryAppliedStore, MemoryPendingStore } from './logStores.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppMessageOutboxStore } from '../appMessageOutbox.js';
import type { AppMessageSenderDeps } from '../appMessageSend.js';
import type { DroppableOutbox } from '../outboxShared.js';
import { makeTestCluster, waitFor } from './logTestCluster.js';
import { neverQueuedWire } from './logWiring.js';

// MACH-281: a log message is best effort. Nothing is kept in the outbox for a machine that does not answer; it catches up with log-fetch when it is back.

const UA = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const UB = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const a = generateSigningKeyPair();
const b = generateSigningKeyPair();
const T0 = 1_800_000_000;

describe('log wire over the real sender', () => {
  it('a machine that cannot be reached: the send fails with the cause and the outbox stays empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-besteffort-'));
    try {
      const deps: AppMessageSenderDeps & { outbox: DroppableOutbox } = {
        self: { uuid: UA, privateKeyPkcs8: a.privateKeyPkcs8 },
        outbox: new AppMessageOutboxStore(join(dir, 'outbox.json'), { now: () => T0, audit: { write: () => undefined } }),
        now: () => T0,
        peer: (uuid) => (uuid === UB ? { name: 'midgard2', identityPublicKey: b.publicKey } : undefined),
        connect: async () => {
          throw new Error('connection refused');
        },
      };
      const wire = neverQueuedWire(() => deps);
      await expect(wire.send(UB, 'log-decide', new TextEncoder().encode('{}'), 120)).rejects.toThrow(/midgard2 is not reachable.*Nothing was queued/);
      expect(deps.outbox.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a log message too large for a machine of an older build', () => {
  it.each(['app-message-too-large', 'too-large'])('its refusal "%s" names the update to run there', async (reason) => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-oldpeer-'));
    try {
      const deps: AppMessageSenderDeps & { outbox: DroppableOutbox } = {
        self: { uuid: UA, privateKeyPkcs8: a.privateKeyPkcs8 },
        outbox: new AppMessageOutboxStore(join(dir, 'outbox.json'), { now: () => T0, audit: { write: () => undefined } }),
        now: () => T0,
        peer: (uuid) => (uuid === UB ? { name: 'midgard2', identityPublicKey: b.publicKey } : undefined),
        connect: async () => ({ send: () => undefined, next: async () => ({ type: 'refused', reason, message: 'too big for me' }), close: () => undefined }),
      };
      await expect(neverQueuedWire(() => deps).send(UB, 'log-entries', new Uint8Array(100_000), 120)).rejects.toThrow(/midgard2 runs an older build.*machine cli update` on midgard2/);
      expect(deps.outbox.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a warning about a machine whose name cannot be read', () => {
  it('names the uuid and the cause, it never throws from the failure handler of a send', async () => {
    const lines: string[] = [];
    const node = createLogService({
      self: { uuid: UA, privateKeyPkcs8: a.privateKeyPkcs8 },
      stores: { voter: new MemoryVoterStore(), counter: new MemoryCounterStore(), decided: new MemoryDecidedStore(), applied: new MemoryAppliedStore(), pending: new MemoryPendingStore() },
      wire: { send: async () => Promise.reject(new Error('connection refused')) },
      peers: () => [UB],
      probe: async () => [UB],
      resolveKey: () => undefined,
      nameOf: () => {
        throw new Error('machine.json is unreadable');
      },
      now: () => T0,
      settings: () => DEFAULT_LOG_SETTINGS,
      random: () => 0.5,
      sleep: async () => undefined,
      log: (line) => void lines.push(line),
    });
    node.start();
    await waitFor(() => lines.some((l) => l.includes('was not sent')), 'the warning of the failed send');
    expect(lines.join('\n')).toContain(`log-fetch to ${UB} (name unknown: machine.json is unreadable) was not sent: connection refused`);
    node.stop();
  });
});

describe('decided command and a machine that is off', () => {
  it('the decide sent to a machine outside R is lost, and it converges with log-fetch when it starts', async () => {
    const c = makeTestCluster(3, { startAll: false });
    c.sleep('m3');
    c.m('m1').node.start();
    c.m('m2').node.start();
    const ids: string[] = [];
    for (const n of ['A', 'B']) {
      const id = (await c.m('m1').node.submit({ topic: 'demo', args: { n } })).id;
      ids.push(id);
      await waitFor(() => c.m('m1').node.result(id).state === 'done' && c.m('m2').node.result(id).state === 'done', `${n} done on m1 and m2`);
    }
    // only the decision is tried on m3 (best effort): no vote request reaches out to a machine outside R
    expect([...new Set(c.sent.filter((s) => s.from === 'm1' && s.to === 'm3').map((s) => s.topic))].filter((t) => t !== 'log-fetch')).toEqual(['log-decide']);

    await c.wake('m3');
    await waitFor(() => ids.every((id) => c.m('m3').node.result(id).state === 'done'), 'm3 caught up by fetch');
    expect(c.m('m3').applied.map((x) => x.index)).toEqual([1, 2]);
  });

  it('a machine that missed the probe but is awake gets the decide at once, verifies it and applies it, outside R', async () => {
    const c = makeTestCluster(3);
    c.slow.add('m3');
    // m3 is caught up before the command exists: only the decide can bring it the entry
    await c.m('m3').node.askPeers(['m1', 'm2']);
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.m('m3').node.result(id).state === 'done', 'm3 applied from the decide');
    expect((await c.m('m3').stores.decided.get(1))!.certificate).toMatchObject({ reached: ['m1', 'm2'] });
    expect(c.m('m3').applied.map((x) => [x.index, x.catchup])).toEqual([[1, false]]);
    expect(c.sent.filter((s) => s.to === 'm3' && (s.topic === 'log-prepare' || s.topic === 'log-accept'))).toEqual([]);
  });
});
