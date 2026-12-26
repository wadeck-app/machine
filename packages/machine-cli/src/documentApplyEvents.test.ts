import { rmSync } from 'node:fs';
import type { MachineEvent, OpItem } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { createDocumentApplier } from './documentApply.js';
import { readMachine } from './identity.js';
import { installPolicy } from './network.js';
import { expectDeclaredPayload } from './machineEventsCheck.testUtil.js';
import { NOW, block, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';

// MACH-289: what the ONE applier tells the queue, after the change is saved and only for a change that really happened here.

const dirs: StoreFixture[] = [];
afterEach(() => {
  for (const f of dirs.splice(0)) rmSync(f.dir, { recursive: true, force: true });
});
const put = (text: string): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'put', expanded: text });

function machine() {
  const fx = makeStoreFixture();
  dirs.push(fx);
  installPolicy(fx.dir, fx.policy(1, [entry('a'), entry('b')]), { now: NOW });
  const events: MachineEvent[] = [];
  const apply = createDocumentApplier({ configDir: fx.dir, self: readMachine(fx.dir), now: () => NOW, events: { emit: (e) => void events.push(e) } });
  return { fx, apply, events, uuid: readMachine(fx.dir).uuid };
}

describe('events of the document applier', () => {
  it('a restriction op (format 1) gives machine.allow.revoked and a block machine.allow.revoked deny, ids only', () => {
    const m = machine();
    const doc = m.fx.document('policy-op', m.fx.op([rm('a'), block('rm -rf')]));
    expect(m.apply(doc)).toMatchObject({ status: 'installed' });
    expect(m.events.map((e) => [e.name, (e.payload as { decision: string }).decision])).toEqual([
      ['machine.allow.revoked', 'revoke'],
      ['machine.allow.revoked', 'deny'],
    ]);
    expect(m.events[0]!.payload).toMatchObject({ machine: m.uuid, id: doc.body.id, peer: 'defaults', version: null });
    for (const e of m.events) expectDeclaredPayload(e);
    expect(JSON.stringify(m.events)).not.toContain('rm -rf');
  });

  it('an allow op (format 2) gives machine.allow.signed', () => {
    const m = machine();
    expect(m.apply(m.fx.document('policy-op', m.fx.op([put('uptime')])))).toMatchObject({ status: 'installed' });
    expect(m.events.map((e) => e.name)).toEqual(['machine.allow.signed']);
    expectDeclaredPayload(m.events[0]!);
  });

  it('the same op again (replay) gives nothing', () => {
    const m = machine();
    const doc = m.fx.document('policy-op', m.fx.op([put('uptime')]));
    m.apply(doc);
    m.apply(doc);
    expect(m.events).toHaveLength(1);
  });

  it('a refused op gives nothing', () => {
    const m = machine();
    const op = m.fx.op([rm('a')]);
    const forged = { ...op, signature: `${op.signature.slice(0, -4)}AAAA` };
    expect(m.apply(m.fx.document('policy-op', forged))).toMatchObject({ status: 'refused' });
    expect(m.events).toEqual([]);
  });

  it('a whole policy gives machine.policy.changed with its version, once', () => {
    const m = machine();
    const doc = m.fx.document('policy', m.fx.policy(2, [entry('a'), entry('c')]));
    expect(m.apply(doc)).toMatchObject({ status: 'installed', kind: 'policy' });
    m.apply(doc);
    expect(m.events).toHaveLength(1);
    expect(m.events[0]).toMatchObject({ name: 'machine.policy.changed', payload: { machine: m.uuid, version: 2, id: doc.body.id, peer: 'whole-policy', decision: 'installed' } });
    expectDeclaredPayload(m.events[0]!);
  });
});
