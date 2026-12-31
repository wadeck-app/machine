import { statSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { type Attachment, getErrorMessage, isRecord, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, parseAttachments } from '@wadeck-app/machine-core';
import { listActors, readActorState } from '../log/actorStore.js';
import { checkProtocol, type DistributeErrorCode } from '../log/distributeProtocol.js';
import { logSettingsFile, type LogSettings } from '../log/logSettings.js';
import type { BlobStore } from './blobStore.js';
import type { BlobSweeper } from './blobSweeper.js';

// The files of a submit and the `blobStatus` command (attachments.md sections 8 and 9). The daemon copies and hashes them: the caller may delete the sources after the answer.

export interface BlobSubmitDeps {
  configDir: string;
  store: Pick<BlobStore, 'ingest' | 'entries' | 'has' | 'partOffset'>;
  sweeper: Pick<BlobSweeper, 'hold' | 'makeRoom'>;
  settings: () => LogSettings;
  /** The messages removed because no machine holds a file of theirs. */
  lost: () => Promise<Array<{ index: number; id: string; reason: string }>>;
}

export interface BlobRefusal {
  ok: false;
  code: DistributeErrorCode;
  message: string;
  fix: string;
}

export type BlobStatusAnswer =
  | { ok: true; files: number; bytes: number; maxBytes: number; keepDays: number; waiting: Array<{ id: string; actor: string; missing: string[] }>; lost: Array<{ id: string; cause: string }> }
  | BlobRefusal;

export interface BlobSubmit {
  /** Copies the files of `attachments` (`[{ path, name? }]`) into the store and keeps them until `release`. Nothing is copied when it refuses. */
  prepare: (raw: unknown, actor: string) => { ok: true; attachments: Attachment[]; release: () => void } | BlobRefusal;
  status: (payload?: unknown) => Promise<BlobStatusAnswer>;
}

interface Source {
  path: string;
  name: string;
  size: number;
}

/** A hash no file has, one per source: the room is asked before anything is read. */
const placeholder = (i: number): string => i.toString(16).padStart(64, '0');

const refuse = (code: DistributeErrorCode, message: string, fix: string): BlobRefusal => ({ ok: false, code, message: `${message}. Nothing was submitted.`, fix });

export function createBlobSubmit(deps: BlobSubmitDeps): BlobSubmit {
  const prepare: BlobSubmit['prepare'] = (raw, actor) => {
    const retry = `machine distribute --actor ${actor} --attach <file> -- <command>`;
    const invalid = (why: string): BlobRefusal => refuse('attachment-invalid', why, `attach 1 to ${MAX_ATTACHMENTS_PER_MESSAGE} readable regular files of at most ${MAX_ATTACHMENT_BYTES} bytes each: ${retry}`);
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      return invalid(`"attachments" must be a list of 1 to ${MAX_ATTACHMENTS_PER_MESSAGE} { path, name? }: a message carries at most ${MAX_ATTACHMENTS_PER_MESSAGE}`);
    }
    const sources: Source[] = [];
    for (const item of raw as unknown[]) {
      if (!isRecord(item) || typeof item['path'] !== 'string' || (item['name'] !== undefined && typeof item['name'] !== 'string')) {
        return invalid('each entry of "attachments" is { path: "<absolute path>", name?: "<file name>" }');
      }
      const path = item['path'];
      if (!isAbsolute(path)) {
        return invalid(`${path} cannot be attached: give an absolute path`);
      }
      let size: number;
      try {
        const stats = statSync(path);
        if (!stats.isFile()) {
          return invalid(`${path} cannot be attached: it is not a regular file`);
        }
        size = stats.size;
      } catch (e) {
        return invalid(`${path} cannot be attached: ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'it does not exist' : `it cannot be read (${getErrorMessage(e)})`}`);
      }
      if (size > MAX_ATTACHMENT_BYTES) {
        return invalid(`${path} cannot be attached: it is ${size} bytes, above ${MAX_ATTACHMENT_BYTES} (10 MiB)`);
      }
      sources.push({ path, name: item['name'] ?? basename(path), size });
    }
    // the names, by the rules every machine applies to the descriptors
    const names = parseAttachments(sources.map((s) => ({ name: s.name, size: s.size, sha256: placeholder(0) })));
    if (!names.ok) {
      return invalid(names.reason);
    }
    const total = sources.reduce((sum, s) => sum + s.size, 0);
    const { attachmentStoreMaxBytes: cap } = deps.settings();
    const setting = `attachmentStoreMaxBytes of ${logSettingsFile(deps.configDir)}`;
    if (total > cap) {
      return refuse('attachments-too-large', `the attachments are ${total} bytes, the limit of the store is ${cap} (${setting})`, `raise attachmentStoreMaxBytes in that file, or send smaller files: ${retry}`);
    }
    try {
      const room = deps.sweeper.makeRoom(sources.map((s, i) => ({ sha256: placeholder(i + 1), size: s.size })));
      if (!room.ok) {
        const holding = room.holding.map((h) => `actor "${h.actor}" (head ${h.id}: ${h.bytes} bytes)`).join(', ');
        const skips = room.holding.map((h) => `machine distribute skip ${h.actor} ${h.id}`).join(', ');
        return refuse('attachment-store-full', `no room for ${total} bytes: ${holding === '' ? 'files of submits in progress' : `queued messages of ${holding}`} keep the store (${setting}: ${room.maxBytes})`, `${skips === '' ? '' : `let those queues run, or drop their head: ${skips}; or `}raise attachmentStoreMaxBytes in ${logSettingsFile(deps.configDir)}`);
      }
      // synchronous from here to `hold`: no purge can run in between
      const attachments = sources.map((s) => ({ name: s.name, ...pick(deps.store.ingest(s.path)) }));
      return { ok: true, attachments, release: deps.sweeper.hold(attachments.map((a) => a.sha256)) };
    } catch (e) {
      return invalid(getErrorMessage(e));
    }
  };

  const status: BlobSubmit['status'] = async (payload) => {
    const proto = checkProtocol(isRecord(payload) ? payload['protocol'] : undefined);
    if (!proto.ok) {
      return { ok: false, code: proto.code, message: proto.message, fix: proto.fix };
    }
    const here = deps.store.entries().filter((f) => deps.store.has(f.sha256) || deps.store.partOffset(f.sha256) > 0);
    const waiting = listActors(deps.configDir).flatMap((actor) =>
      (readActorState(deps.configDir, actor)?.items ?? []).flatMap((m) => {
        const missing = (m.attachments ?? []).filter((a) => !deps.store.has(a.sha256)).map((a) => a.name);
        return missing.length === 0 ? [] : [{ id: m.id, actor, missing }];
      }),
    );
    const { attachmentStoreMaxBytes: maxBytes, attachmentKeepDays: keepDays } = deps.settings();
    return { ok: true, files: here.length, bytes: here.reduce((sum, f) => sum + f.size, 0), maxBytes, keepDays, waiting, lost: (await deps.lost()).map((l) => ({ id: l.id, cause: l.reason })) };
  };

  return { prepare, status };
}

/** The descriptor fields in their wire order. */
const pick = ({ size, sha256 }: { size: number; sha256: string }): { size: number; sha256: string } => ({ size, sha256 });
