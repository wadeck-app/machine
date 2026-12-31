import { emptyActorQueue, reduceActorQueue, type ActorMessage, type PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { cmdApplier } from './cmdApplier.js';
import { distributeCommands } from './distributeCommands.js';
import { DISTRIBUTE_PROTOCOL as protocol } from './distributeProtocol.js';
import { makeTestCluster, waitFor } from './logTestCluster.js';

// What an SDK caller relies on for a message to an actor: the id it got is the id of the delivery line, and it can tell which machine entry is its own.

describe('a message to an actor, submitted by the SDK command', () => {
  it('delivers the line with the submitted id on every machine, and the watch answer names the calling machine', async () => {
    const queued = new Map<string, ActorMessage>();
    const c = makeTestCluster(3, {
      reports: true,
      extraAppliers: (id) => ({
        cmd: cmdApplier({ configDir: 'unused-by-this-path', self: { uuid: id, name: id }, policy: () => ({}) as PolicyBody, policyMode: () => 'admin', usage: { count: () => 0, record: () => undefined }, audit: { write: () => undefined }, now: () => 1_000_000, nameOf: (u) => u, isKnownMachine: () => true, idempotent: () => false, blobs: { addRef: () => undefined }, actors: { enqueue:(_actor, message) => void queued.set(id, message) } }),
      }),
    });
    const cmds = distributeCommands({ service: () => c.m('m1').node, awaits: () => c.m('m1').awaits, settings: () => c.settings, precheck: () => ({ refused: [], unknown: [] }) });

    const sub = await cmds.distributeSubmit({ protocol, text: 'task create', stdin: '{"a":1}', actor: 'task' });
    if (!sub.ok) {
      throw new Error(sub.message);
    }
    await waitFor(() => queued.size === 3, 'the message queued on the 3 machines');

    for (const message of queued.values()) {
      const state = reduceActorQueue(emptyActorQueue('task'), { kind: 'enqueue', message }, { maxAttempts: 1 }).state;
      const { deliver } = reduceActorQueue(state, { kind: 'deliver', gate: { ok: true }, wake: true }, { maxAttempts: 1 });
      expect(deliver).toMatchObject({ id: sub.id, command: 'task create', stdin: '{"a":1}' });
    }
    expect(await cmds.distributeWatch({ protocol, id: sub.id, revision: 0 })).toMatchObject({ ok: true, self: 'm1' });
  });
});
