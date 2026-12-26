import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MACHINE_EVENT_NAMES, MACHINE_QUEUE_SOURCE, machineEventDeclarations, type MachineEvent } from '@wadeck-app/machine-core';
import { startFakeQueueDaemon, type FakeQueueDaemon } from '@wadeck-app/queue-sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectDeclaredPayload } from './machineEventsCheck.testUtil.js';
import { createQueueEventSink, type EventPublisher } from './queueEventSink.js';

const event: MachineEvent = { name: 'machine.inbox.received', payload: { topic: 'task', id: 'm1', from: 'u1', at: '2026-12-26T10:00:00.000Z' } };

describe('the catalog and the code', () => {
  it('declares every event name exactly once, under valid queue limits', () => {
    expect(machineEventDeclarations.map((d) => d.name).sort()).toEqual(Object.keys(MACHINE_EVENT_NAMES).sort());
    for (const d of machineEventDeclarations) {
      expect(d.description.length, d.name).toBeGreaterThan(0);
      expect(d.description.length, d.name).toBeLessThanOrEqual(500);
      expect(d.name.length).toBeLessThanOrEqual(128);
      expect(d.name).toMatch(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/);
    }
    expect(MACHINE_QUEUE_SOURCE).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
  });

  it('each example has exactly the declared fields with the declared types, and the correlation key names a declared field', () => {
    for (const d of machineEventDeclarations) {
      expectDeclaredPayload({ name: d.name, payload: d.example } as unknown as MachineEvent);
      const properties = (d.schema as { properties: Record<string, unknown> }).properties;
      expect(Object.keys(properties), d.name).toContain(d.correlationKey.replace(/^payload\./, ''));
    }
  });

  it('the inbox event never carries the message body', () => {
    const d = machineEventDeclarations.find((x) => x.name === 'machine.inbox.received')!;
    expect(Object.keys((d.schema as { properties: object }).properties).sort()).toEqual(['at', 'from', 'id', 'topic']);
  });
});

describe('the queue adapter, against a fake queue daemon', () => {
  let daemon: FakeQueueDaemon;
  let dir: string;
  beforeEach(async () => {
    // The setup file switches the SDK off for every test: this adapter test talks to a throwaway daemon on purpose.
    vi.stubEnv('QUEUE_SDK_OFF', '');
    daemon = await startFakeQueueDaemon();
    dir = mkdtempSync(join(tmpdir(), 'machine-qsink-'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await daemon.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('pushes the event with its payload, and flush waits for it', async () => {
    const sink = createQueueEventSink({ log: () => undefined, configDir: daemon.configDir, cwd: dir });
    sink.emit(event);
    await sink.flush();
    expect(daemon.pushes().map((p) => ({ event: p.event, payload: p.payload }))).toEqual([{ event: event.name, payload: event.payload }]);
  });

  it('declares the whole catalog under the source machine', async () => {
    const sink = createQueueEventSink({ log: () => undefined, configDir: daemon.configDir, cwd: dir });
    await sink.declareEvents();
    expect(daemon.registrations()).toEqual([expect.objectContaining({ source: MACHINE_QUEUE_SOURCE, events: JSON.parse(JSON.stringify(machineEventDeclarations)) })]);
  });

  it('a refused declaration is logged with the queue reasons, never thrown', async () => {
    daemon.respondNextRegistration({ status: 'rejected', reason: 'bad', problems: [{ path: 'events[0].name', message: 'too long' }] });
    const lines: string[] = [];
    const sink = createQueueEventSink({ log: (l) => lines.push(l), configDir: daemon.configDir, cwd: dir });
    await expect(sink.declareEvents()).resolves.toBeUndefined();
    expect(lines.join('\n')).toMatch(/not stored.*events\[0\]\.name: too long/s);
  });
});

describe('a queue failure never fails the caller', () => {
  const publisher = (publishAndWait: EventPublisher['publishAndWait']): EventPublisher => ({ publishAndWait, registerEvents: () => Promise.resolve({ status: 'registered', count: 5 }) });

  it('a dropped push is logged once with the event and the reason of the SDK (which carries the fix)', async () => {
    const lines: string[] = [];
    const sink = createQueueEventSink({ log: (l) => lines.push(l), publisher: publisher(() => Promise.resolve({ status: 'dropped', reason: 'the queue daemon is not running' })) });
    expect(() => sink.emit(event)).not.toThrow();
    await sink.flush();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/machine\.inbox\.received.*not delivered.*the queue daemon is not running/s);
  });

  it('an unknown outcome says the event MAY be recorded', async () => {
    const lines: string[] = [];
    const sink = createQueueEventSink({ log: (l) => lines.push(l), publisher: publisher(() => Promise.resolve({ status: 'unknown', reason: 'timeout' })) });
    sink.emit(event);
    await sink.flush();
    expect(lines[0]).toMatch(/MAY be recorded.*timeout/s);
  });

  it('a publisher that rejects or throws is contained and logged', async () => {
    const lines: string[] = [];
    const sink = createQueueEventSink({ log: (l) => lines.push(l), publisher: publisher(() => Promise.reject(new Error('boom'))) });
    sink.emit(event);
    const thrower = createQueueEventSink({ log: (l) => lines.push(l), publisher: publisher(() => { throw new Error('sync boom'); }) });
    expect(() => thrower.emit(event)).not.toThrow();
    await Promise.all([sink.flush(), thrower.flush()]);
    expect(lines.join('\n')).toMatch(/boom/);
    expect(lines.join('\n')).toMatch(/sync boom/);
  });

  it('a failure to build the publisher is logged, not thrown', async () => {
    const lines: string[] = [];
    const sink = createQueueEventSink({ log: (l) => lines.push(l), createPublisher: () => { throw new Error('no sdk'); } });
    expect(() => sink.emit(event)).not.toThrow();
    await sink.flush();
    await expect(sink.declareEvents()).resolves.toBeUndefined();
    expect(lines.join('\n')).toMatch(/no sdk/);
  });
});
