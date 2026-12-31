import { type ActorDeliveryLine, type ActorMessage, type Attachment, getErrorMessage, type Json, lostVerdict } from '@wadeck-app/machine-core';
import { listActors, readActorState } from '../log/actorStore.js';
import { logSettingsFile } from '../log/logSettings.js';
import type { BlobFetchResult, BlobHolder, WantedFile } from './blobFetch.js';
import type { BlobStore } from './blobStore.js';
import type { BlobSweeper, Room } from './blobSweeper.js';

// Brings the files of the queued messages here (attachments.md section 5) and tells the actor host whether a head may be delivered.
// One round at a time, triggered by events only (no timer): enqueue, daemon start, peer contact, a message leaving a queue, a change of policy or settings.

/** A peer that speaks often must not start a round each time. */
const CONTACT_SECONDS = 30;

export interface BlobFeederDeps {
  configDir: string;
  self: { name: string };
  store: Pick<BlobStore, 'addRef' | 'verify' | 'path' | 'has'>;
  sweeper: Pick<BlobSweeper, 'makeRoom'>;
  fetch: (file: WantedFile, holders: readonly BlobHolder[]) => Promise<BlobFetchResult>;
  /** Every registered, non-revoked machine but this one. */
  holders: () => BlobHolder[];
  /** Whether the message passes the checks of its delivery, without consuming a call: nothing is fetched otherwise. */
  allowed: (actor: string, message: ActorMessage) => boolean;
  keepDays: () => number;
  /** Epoch seconds. */
  now: () => number;
  audit: (record: Record<string, Json>) => void;
  log: (line: string) => void;
  /** Tries the queue of this actor again. */
  wake: (actor: string) => void;
  lost: (actor: string, id: string, reason: string) => void;
}

export type FilesGate =
  | { ok: true; attachments: NonNullable<ActorDeliveryLine['attachments']> }
  | { ok: false; code: 'attachments'; reason: string }
  /** A round is running or about to: nothing is told yet. */
  | { ok: 'wait' };

export interface BlobFeeder {
  gate: (actor: string, message: ActorMessage) => FilesGate;
  /** Starts a round, or one more after the running one. */
  kick: () => void;
  /** A registered machine connected: a round when a message waits for a file. */
  peerContact: (uuid: string) => void;
  stop: () => void;
}

interface Work {
  actor: string;
  message: ActorMessage;
  isHead: boolean;
}

const named = (files: readonly Attachment[]): string => files.map((f) => `${f.name} (${f.size} bytes)`).join(', ');

export function createBlobFeeder(deps: BlobFeederDeps): BlobFeeder {
  /** Message id to why its files cannot be here now. */
  const reasons = new Map<string, string>();
  const contacts = new Map<string, number>();
  let running = false;
  let again = false;
  let stopped = false;

  const present = (file: Attachment): boolean => {
    const state = deps.store.verify(file.sha256);
    if (state === 'altered') {
      deps.audit({ event: 'attachment-rejected', sha256: file.sha256, size: file.size, reason: 'the stored file was altered' });
      deps.log(`[warn] attachment ${file.sha256} no longer matched its hash and was deleted: it is fetched again`);
    }
    return state === 'ok';
  };

  const queues = () =>
    listActors(deps.configDir).flatMap((actor) => {
      try {
        const state = readActorState(deps.configDir, actor);
        return state === undefined ? [] : [state];
      } catch (e) {
        deps.log(`[warn] attachments: nothing is fetched for actor "${actor}": ${getErrorMessage(e)}`);
        return [];
      }
    });
  const headOf = (actor: string) => queues().find((q) => q.actor === actor);
  const skip = (actor: string, id: string): string => `machine distribute skip ${actor} ${id}`;

  const noRoom = ({ actor, message }: Work, room: Extract<Room, { ok: false }>): string => {
    const held = room.holding.map((h) => `actor "${h.actor}" (head ${h.id}: ${h.bytes} bytes, ${skip(h.actor, h.id)})`).join(', ');
    return `no room for the ${room.incomingBytes} bytes of the attachments of ${message.id}: attachmentStoreMaxBytes is ${room.maxBytes}. Fix: raise it in ${logSettingsFile(deps.configDir)}, or drop the message: ${skip(actor, message.id)}${held === '' ? '' : `. Held by ${held}`}`;
  };

  const feed = async (work: Work): Promise<void> => {
    const { actor, message, isHead } = work;
    const files = message.attachments as Attachment[];
    reasons.delete(message.id);
    if (!deps.allowed(actor, message)) {
      return;
    }
    const missing = files.filter((f) => !present(f));
    if (missing.length === 0) {
      return;
    }
    // the entry of a queued file may have been purged to make room for a head
    for (const f of files) deps.store.addRef(f.sha256, f.size, { index: message.index, at: message.at });
    const room = deps.sweeper.makeRoom(files, isHead ? { actor } : undefined);
    if (!room.ok) {
      if (isHead) {
        reasons.set(message.id, noRoom(work, room));
      }
      return;
    }
    const all = deps.holders();
    const holders = [...all.filter((h) => h.uuid === message.author), ...all.filter((h) => h.uuid !== message.author)];
    const failed: { file: Attachment; result: BlobFetchResult }[] = [];
    for (const file of missing) {
      const result = await deps.fetch(file, holders);
      if (!result.ok) {
        failed.push({ file, result });
      }
    }
    // a message behind a head is judged when it becomes the head
    if (failed.length === 0 || !isHead || stopped || headOf(actor)?.items[0]?.id !== message.id) {
      return;
    }
    const asked = [...new Map(failed.flatMap((f) => f.result.answers).map((a) => [a.uuid, `${a.name} ${a.answer}${a.detail === undefined ? '' : ` (${a.detail})`}`])).values()].join(', ');
    const lost = failed.filter((f) => lostVerdict({ answers: f.result.answers.map((a) => a.answer), messageAt: message.at, keepDays: deps.keepDays(), now: deps.now() }));
    if (lost.length > 0) {
      for (const { file } of lost) deps.audit({ event: 'attachment-lost', sha256: file.sha256, size: file.size });
      deps.lost(actor, message.id, `${named(lost.map((f) => f.file))} of message ${message.id}: no machine holds it any more (${asked === '' ? 'no other machine is registered' : asked})`);
      return;
    }
    reasons.set(
      message.id,
      `${named(failed.map((f) => f.file))} of ${message.id} not on ${deps.self.name} yet. It is fetched by itself when a machine that holds it connects. Fix: wake one, or drop the message: ${skip(actor, message.id)}. Asked: ${asked === '' ? 'no other machine is registered here' : asked}`,
    );
  };

  /** One pass over every queued message with files: the heads first, then the others, each group by log index. */
  const round = async (): Promise<Work[]> => {
    const work = queues()
      .flatMap((q) => q.items.map((message, i): Work => ({ actor: q.actor, message, isHead: i === 0 })))
      .filter((w) => (w.message.attachments?.length ?? 0) > 0)
      .sort((a, b) => Number(b.isHead) - Number(a.isHead) || a.message.index - b.message.index);
    for (const id of reasons.keys()) {
      if (!work.some((w) => w.message.id === id)) {
        reasons.delete(id);
      }
    }
    for (const item of work) {
      // it may have left its queue while another one was fetched
      if (stopped || headOf(item.actor)?.items.some((m) => m.id === item.message.id) !== true) {
        continue;
      }
      try {
        await feed(item);
      } catch (e) {
        reasons.set(item.message.id, `the attachments of ${item.message.id} could not be handled: ${getErrorMessage(e)}. Fix: correct that cause, or drop the message: ${skip(item.actor, item.message.id)}`);
      }
    }
    return work;
  };

  const run = async (): Promise<void> => {
    const handled: Work[] = [];
    do {
      again = false;
      handled.push(...(await round()));
    } while (again && !stopped);
    running = false;
    // only what was handled: each has its files, a reason or a refusal now, so waking it cannot start another round for nothing
    const ids = new Set(handled.map((w) => w.message.id));
    for (const q of stopped ? [] : queues()) {
      if (q.items[0] !== undefined && ids.has(q.items[0].id) && q.head.phase !== 'unavailable') {
        try {
          deps.wake(q.actor);
        } catch (e) {
          deps.log(`[warn] attachments: actor "${q.actor}" was not tried again: ${getErrorMessage(e)}. Fix the cause named there, then run \`machine distribute status\``);
        }
      }
    }
  };

  const kick = (): void => {
    if (stopped) {
      return;
    }
    if (running) {
      again = true;
      return;
    }
    running = true;
    // never inside the call of the queue step that asked
    void Promise.resolve()
      .then(run)
      .catch((e: unknown) => {
        running = false;
        deps.log(`[warn] attachments: the fetch round failed, the next event starts another: ${getErrorMessage(e)}`);
      });
  };

  return {
    gate(_actor, message) {
      const files = message.attachments as Attachment[];
      if (files.every(present)) {
        reasons.delete(message.id);
        return { ok: true, attachments: files.map((f) => ({ ...f, path: deps.store.path(f.sha256) })) };
      }
      if (running) {
        return { ok: 'wait' };
      }
      const reason = reasons.get(message.id);
      if (reason !== undefined) {
        return { ok: false, code: 'attachments', reason };
      }
      kick();
      return { ok: 'wait' };
    },
    kick,
    peerContact(uuid) {
      const last = contacts.get(uuid);
      if (reasons.size === 0 || (last !== undefined && deps.now() - last < CONTACT_SECONDS)) {
        return;
      }
      contacts.set(uuid, deps.now());
      kick();
    },
    stop() {
      stopped = true;
    },
  };
}
