import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_INBOX_MAX_MESSAGES, APP_INBOX_TOPICS, AppMessageHandlers, appInboxFile, readAppInbox, taskInboxHandler, type ReceivedAppMessage } from './appMessageHandlers.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-appinbox-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const msg = (n: number): ReceivedAppMessage => ({ id: `1b4e28ba-2fa1-4d3b-a3f4-0123456789ab:${String(n).padStart(22, 'a')}`, origin: '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab', topic: 'task', issuedAt: 1, notAfter: 2, payload: new Uint8Array([1, 2, 3]) });

describe('app-message handlers', () => {
  it('a topic has exactly one handler and a bad topic is refused, naming the cause', () => {
    const h = new AppMessageHandlers();
    h.register('task', () => undefined);
    expect(() => h.register('task', () => undefined)).toThrow(/already has a handler/);
    expect(() => h.register('Bad Topic', () => undefined)).toThrow(/must match/);
    expect(h.topics()).toEqual(['task']);
    expect(h.get('other')).toBeUndefined();
  });

  it('the task handler stores the message once (same id twice = one entry) in app-inbox.json', () => {
    const handle = taskInboxHandler(dir, () => 50);
    handle(msg(1));
    handle(msg(1));
    expect(readAppInbox(dir).messages).toEqual([{ id: msg(1).id, origin: msg(1).origin, topic: 'task', issuedAt: 1, notAfter: msg(1).notAfter, receivedAt: 50, payloadBase64: 'AQID' }]);
  });

  it('a corrupt inbox is never replaced by an empty one', () => {
    writeFileSync(appInboxFile(dir), '{oops');
    expect(() => taskInboxHandler(dir, () => 1)(msg(1))).toThrow(/app-inbox\.json cannot be read.*NOT replaced/);
  });

  it('a full inbox throws (the sender is not acknowledged) and says how to make room', () => {
    writeFileSync(appInboxFile(dir), JSON.stringify({ v: 1, messages: Array.from({ length: APP_INBOX_MAX_MESSAGES }, (_, i) => ({ id: `x${i}`, origin: 'o', topic: 'task', issuedAt: 1, receivedAt: 1, payloadBase64: '' })) }));
    expect(() => taskInboxHandler(dir, () => 1)(msg(1))).toThrow(/is full.*not acknowledged/);
  });
});

describe('topics kept in the app inbox', () => {
  it('the wrapper topics of task and flow (and the worker presence of flow) are all registered, once each, with valid names', () => {
    expect([...APP_INBOX_TOPICS].sort()).toEqual(['flow-request', 'flow-result', 'task', 'task-result', 'worker-presence', 'worker-registration']);
    const handlers = new AppMessageHandlers();
    for (const topic of APP_INBOX_TOPICS) handlers.register(topic, () => undefined);
    expect(handlers.topics()).toEqual([...APP_INBOX_TOPICS].sort());
  });
});
