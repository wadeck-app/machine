import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MachineEvent } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_INBOX_MAX_MESSAGES, appInboxFile, taskInboxHandler, type ReceivedAppMessage } from './appMessageHandlers.js';
import { expectDeclaredPayload } from './machineEventsCheck.testUtil.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-appinbox-ev-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const msg = (id: string): ReceivedAppMessage => ({ id, origin: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', topic: 'task', issuedAt: 1, notAfter: 2, payload: new Uint8Array([1, 2, 3]) });
const recorder = (): { events: MachineEvent[]; emit: (e: MachineEvent) => void } => {
  const events: MachineEvent[] = [];
  return { events, emit: (e) => void events.push(e) };
};

describe('machine.inbox.received (MACH-289)', () => {
  it('is emitted once the message is stored, with topic, id, sender and time, never the body', () => {
    const sink = recorder();
    taskInboxHandler(dir, () => 1_800_000_000, sink)(msg('m1'));
    expect(sink.events).toEqual([{ name: 'machine.inbox.received', payload: { topic: 'task', id: 'm1', from: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', at: '2027-01-15T08:00:00.000Z' } }]);
    expectDeclaredPayload(sink.events[0]!);
    expect(JSON.stringify(sink.events)).not.toContain('AQID');
  });

  it('is not emitted again for a message received twice', () => {
    const sink = recorder();
    const handle = taskInboxHandler(dir, () => 1, sink);
    handle(msg('m1'));
    handle(msg('m1'));
    expect(sink.events).toHaveLength(1);
  });

  it('is not emitted when the message was not stored (full inbox)', () => {
    writeFileSync(appInboxFile(dir), JSON.stringify({ v: 1, messages: Array.from({ length: APP_INBOX_MAX_MESSAGES }, (_, i) => ({ id: `x${i}`, origin: 'o', topic: 'task', issuedAt: 1, receivedAt: 1, payloadBase64: '' })) }));
    const sink = recorder();
    expect(() => taskInboxHandler(dir, () => 1, sink)(msg('m1'))).toThrow(/is full/);
    expect(sink.events).toEqual([]);
  });
});
