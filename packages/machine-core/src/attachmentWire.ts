import { isSha256 } from './attachments.js';
import { isRecord } from './isRecord.js';

// The frames of the attachment fetch on the authenticated peer channel (MACH-347, spec attachments.md section 4). Pure: the base64 is decoded by the caller.

/** Raw bytes per chunk: about 683 KiB once in base64, under the 1 MiB frame. */
export const BLOB_CHUNK_BYTES = 512 * 1024;
const MAX_DATA_CHARS = 4 * Math.ceil(BLOB_CHUNK_BYTES / 3);

export interface BlobGet {
  type: 'blob-get';
  v: 1;
  sha256: string;
  offset: number;
}

export interface BlobChunk {
  type: 'blob-chunk';
  v: 1;
  sha256: string;
  offset: number;
  /** Size of the whole file. */
  size: number;
  /** Base64. */
  data: string;
}

/** Not held complete. Not a refusal. */
export interface BlobAbsent {
  type: 'blob-absent';
  v: 1;
  sha256: string;
}

const isCount = (x: unknown): boolean => Number.isSafeInteger(x) && (x as number) >= 0;

function frame(message: unknown, type: string, fields: readonly string[]): Record<string, unknown> | undefined {
  if (!isRecord(message) || message['type'] !== type || message['v'] !== 1 || !isSha256(message['sha256'])) {
    return undefined;
  }
  const known = new Set(['type', 'v', 'sha256', ...fields]);
  return Object.keys(message).every((k) => known.has(k)) ? message : undefined;
}

export function parseBlobGet(message: unknown): BlobGet | undefined {
  const f = frame(message, 'blob-get', ['offset']);
  return f !== undefined && isCount(f['offset']) ? (f as unknown as BlobGet) : undefined;
}

export function parseBlobChunk(message: unknown): BlobChunk | undefined {
  const f = frame(message, 'blob-chunk', ['offset', 'size', 'data']);
  const data = f?.['data'];
  return f !== undefined && isCount(f['offset']) && isCount(f['size']) && typeof data === 'string' && data.length <= MAX_DATA_CHARS ? (f as unknown as BlobChunk) : undefined;
}

export function parseBlobAbsent(message: unknown): BlobAbsent | undefined {
  return frame(message, 'blob-absent', []) as unknown as BlobAbsent | undefined;
}
