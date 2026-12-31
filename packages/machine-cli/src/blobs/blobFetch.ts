import { type BlobAnswer, getErrorMessage, isRecord, type Json, parseBlobAbsent, parseBlobChunk } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import type { BlobStore } from './blobStore.js';

// The client side of the attachment fetch (attachments.md section 4): one file at a time, one chunk request at a time, from the first holder that gives the declared bytes.
// The caller orders the holders (message author first). Nothing here wakes a machine.

export const DEFAULT_CHUNK_TIMEOUT_MS = 30_000;

export interface BlobHolder {
  uuid: string;
  name: string;
}

export interface HolderAnswer extends BlobHolder {
  answer: BlobAnswer;
  /** Why it did not give the file, with the fix when there is one. */
  detail?: string;
}

export interface BlobFetchResult {
  /** The file is complete and verified in the store. */
  ok: boolean;
  /** One per holder asked, in order. */
  answers: HolderAnswer[];
}

export interface BlobFetchDeps {
  store: Pick<BlobStore, 'has' | 'partOffset' | 'writeChunk' | 'finishPart' | 'dropPart'>;
  /** The authenticated channel to a machine (the path of `machine run`). */
  connect: (uuid: string) => Promise<PeerSession>;
  /** The purge of the store, run before each fetch. */
  sweep: () => void;
  audit: (record: Record<string, Json>) => void;
  log: (line: string) => void;
  chunkTimeoutMs?: number;
}

export interface WantedFile {
  sha256: string;
  size: number;
}

/** The holder gave something that is not the declared file. */
class Rejected extends Error {}

type Outcome = { answer: BlobAnswer; detail?: string };

export function createBlobFetcher(deps: BlobFetchDeps): { fetch: (file: WantedFile, holders: readonly BlobHolder[]) => Promise<BlobFetchResult> } {
  const timeoutMs = deps.chunkTimeoutMs ?? DEFAULT_CHUNK_TIMEOUT_MS;

  const next = (session: PeerSession): Promise<unknown> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no chunk within ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([session.next(), late]).finally(() => clearTimeout(timer));
  };

  /** Asks chunk after chunk from where the part ends, then verifies. */
  const transfer = async (session: PeerSession, { sha256, size }: WantedFile, holder: BlobHolder): Promise<Outcome> => {
    let offset = deps.store.partOffset(sha256);
    // a file of 0 bytes is asked too: the holder has to have it
    while (size === 0 || offset < size) {
      session.send({ type: 'blob-get', v: 1, sha256, offset });
      const message = await next(session);
      if (parseBlobAbsent(message)?.sha256 === sha256) {
        return { answer: 'absent' };
      }
      if (isRecord(message) && message['type'] === 'refused') {
        return message['reason'] === 'unknown-message'
          ? { answer: 'unknown-message', detail: `${holder.name} runs an older build without attachments: run \`machine cli update\` on ${holder.name}` }
          : { answer: 'unreachable', detail: `${holder.name} refused: ${String(message['message'])}` };
      }
      const chunk = parseBlobChunk(message);
      if (chunk === undefined || chunk.sha256 !== sha256 || chunk.offset !== offset) {
        throw new Rejected('its answer is not the chunk that was asked');
      }
      if (chunk.size !== size) {
        deps.store.dropPart(sha256);
        throw new Rejected(`it holds ${chunk.size} bytes, the message declares ${size}`);
      }
      const data = Buffer.from(chunk.data, 'base64');
      if (data.length === 0 && size > 0) {
        throw new Rejected(`it sent no byte at offset ${offset}`);
      }
      if (offset + data.length > size) {
        deps.store.dropPart(sha256);
        throw new Rejected(`it sent more than the declared ${size} bytes`);
      }
      deps.store.writeChunk(sha256, offset, data);
      offset += data.length;
      if (size === 0) {
        break;
      }
    }
    try {
      deps.store.finishPart(sha256);
    } catch (e) {
      throw new Rejected(getErrorMessage(e));
    }
    return { answer: 'held' };
  };

  const fromHolder = async (file: WantedFile, holder: BlobHolder): Promise<Outcome> => {
    let session: PeerSession | undefined;
    const record = { source: holder.uuid, sha256: file.sha256, size: file.size };
    try {
      session = await deps.connect(holder.uuid);
      // bytes left by an earlier attempt may be what is wrong: a rejection is then tried once more from 0 with the same holder
      let resumed = deps.store.partOffset(file.sha256) > 0;
      for (;;) {
        try {
          const outcome = await transfer(session, file, holder);
          if (outcome.answer === 'held') {
            deps.audit({ event: 'attachment-fetched', ...record });
          }
          return outcome;
        } catch (e) {
          if (!(e instanceof Rejected) || !resumed) {
            throw e;
          }
          resumed = false;
          deps.store.dropPart(file.sha256);
        }
      }
    } catch (e) {
      const why = getErrorMessage(e);
      if (e instanceof Rejected) {
        deps.audit({ event: 'attachment-rejected', ...record, reason: why });
        deps.log(`[warn] attachment ${file.sha256} from ${holder.name} rejected: ${why}. The next machine that holds it is asked`);
      }
      // not `absent`: a holder that failed is no proof that the file is lost
      return { answer: 'unreachable', detail: `${holder.name}: ${why}` };
    } finally {
      session?.close();
    }
  };

  const fetchNow = async (file: WantedFile, holders: readonly BlobHolder[]): Promise<BlobFetchResult> => {
    deps.sweep();
    const answers: HolderAnswer[] = [];
    if (deps.store.has(file.sha256)) {
      return { ok: true, answers };
    }
    for (const holder of holders) {
      const outcome = await fromHolder(file, holder);
      answers.push({ uuid: holder.uuid, name: holder.name, ...outcome });
      if (outcome.answer === 'held') {
        return { ok: true, answers };
      }
    }
    return { ok: false, answers };
  };

  let last: Promise<unknown> = Promise.resolve();
  return {
    fetch: (file, holders) => {
      const run = last.then(() => fetchNow(file, holders));
      last = run.catch(() => undefined);
      return run;
    },
  };
}
