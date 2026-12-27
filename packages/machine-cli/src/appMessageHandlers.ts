import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOPIC_PATTERN, isoAt, type MachineEventSink } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// The handlers of app-messages (distributed-mode.md plan step 6): a daemon-side registry keyed by topic. A handler is registered BY CODE (hard rule 3: a message
// only invokes a handler that exists in this build, never a command from the sender). The payload is opaque to machine.

export interface ReceivedAppMessage {
  id: string;
  /** Authenticated machine uuid of the sender. */
  origin: string;
  topic: string;
  issuedAt: number;
  notAfter: number;
  payload: Uint8Array;
}

export type AppMessageHandler = (message: ReceivedAppMessage) => void | Promise<void>;

export class AppMessageHandlers {
  private readonly byTopic = new Map<string, AppMessageHandler>();

  register(topic: string, handler: AppMessageHandler): void {
    if (!TOPIC_PATTERN.test(topic)) {
      throw new Error(`app-message handler: topic "${topic}" must match ${TOPIC_PATTERN}`);
    }
    if (this.byTopic.has(topic)) {
      throw new Error(`app-message handler: the topic "${topic}" already has a handler: a topic has exactly one, change the code that registers the second one`);
    }
    this.byTopic.set(topic, handler);
  }

  get(topic: string): AppMessageHandler | undefined {
    return this.byTopic.get(topic);
  }

  topics(): string[] {
    return [...this.byTopic.keys()].sort();
  }
}

// ---- the `task` topic: a stub that keeps the message for the CLI to read (step 7) ----

export const APP_INBOX_MAX_MESSAGES = 1000;
export const appInboxFile = (configDir: string): string => join(configDir, 'app-inbox.json');

export interface InboxMessage {
  id: string;
  origin: string;
  topic: string;
  issuedAt: number;
  /** Epoch seconds of the expiry the sender signed. Absent in the entries stored before `machine inbox` existed. */
  notAfter?: number;
  receivedAt: number;
  payloadBase64: string;
}

export interface AppInbox {
  v: 1;
  messages: InboxMessage[];
}

/** An absent file is an empty inbox; a file that cannot be read stops the caller (it is never replaced by an empty one: the messages in it were acknowledged). */
export function readAppInbox(configDir: string): AppInbox {
  const file = appInboxFile(configDir);
  if (!existsSync(file)) {
    return { v: 1, messages: [] };
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { v?: unknown; messages?: unknown };
    if (typeof raw !== 'object' || raw === null || raw.v !== 1 || !Array.isArray(raw.messages)) {
      throw new Error('unexpected shape');
    }
    return raw as AppInbox;
  } catch (e) {
    throw new Error(`${file} cannot be read (${(e as Error).message}): it holds the app-messages already acknowledged to their senders. It is NOT replaced by an empty one. Restore it from a backup, or move it aside once you accept to lose them`);
  }
}

/** `machine inbox ack <id>`: the consumer is done with the message (the sender was acknowledged long before). False when the id is not in the inbox. */
export function removeFromAppInbox(configDir: string, id: string): boolean {
  return withFileLock(appInboxFile(configDir), () => {
    const inbox = readAppInbox(configDir);
    const kept = inbox.messages.filter((x) => x.id !== id);
    if (kept.length === inbox.messages.length) {
      return false;
    }
    writeFileAtomic(appInboxFile(configDir), `${JSON.stringify({ ...inbox, messages: kept })}\n`, 0o600);
    return true;
  });
}

/** Stores the message in `<configDir>/app-inbox.json` (payload as base64, never interpreted). A full inbox throws: the sender is not acknowledged and keeps the message. */
export function taskInboxHandler(configDir: string, now: () => number, events?: MachineEventSink): AppMessageHandler {
  return (m) => {
    const stored = withFileLock(appInboxFile(configDir), () => {
      const inbox = readAppInbox(configDir);
      if (inbox.messages.some((x) => x.id === m.id)) {
        return false;
      }
      if (inbox.messages.length >= APP_INBOX_MAX_MESSAGES) {
        throw new Error(`the app inbox ${appInboxFile(configDir)} is full (${APP_INBOX_MAX_MESSAGES} messages): the message was NOT stored and is not acknowledged. Read and clear the inbox, then the sender's retry is accepted`);
      }
      inbox.messages.push({ id: m.id, origin: m.origin, topic: m.topic, issuedAt: m.issuedAt, notAfter: m.notAfter, receivedAt: now(), payloadBase64: Buffer.from(m.payload).toString('base64') });
      writeFileAtomic(appInboxFile(configDir), `${JSON.stringify(inbox)}\n`, 0o600);
      return true;
    });
    // After the message is stored (and the lock released), once per id; the body is never part of the event.
    if (stored) {
      events?.emit({ name: 'machine.inbox.received', payload: { topic: m.topic, id: m.id, from: m.origin, at: isoAt(now()) } });
    }
  };
}

/**
 * Topics whose messages the daemon keeps in app-inbox.json for the wrapper to read (`machine inbox --topic <t>`): task and flow wrappers (flow worker registration included).
 * A topic is added here by code (hard rule 3), never by a message; the message-rights manifest still decides who may send it.
 */
export const APP_INBOX_TOPICS: readonly string[] = ['task', 'task-result', 'flow-request', 'flow-result', 'worker-registration'];
