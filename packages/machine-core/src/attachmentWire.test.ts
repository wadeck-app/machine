import { describe, expect, it } from 'vitest';
import { BLOB_CHUNK_BYTES, parseBlobAbsent, parseBlobChunk, parseBlobGet } from './attachmentWire.js';

const SHA = 'a'.repeat(64);
const get = { type: 'blob-get', v: 1, sha256: SHA, offset: 0 };
const chunk = { type: 'blob-chunk', v: 1, sha256: SHA, offset: 0, size: 3, data: 'YWJj' };

describe('blob frames (attachments.md section 4)', () => {
  it('reads a valid blob-get, blob-chunk and blob-absent', () => {
    expect(parseBlobGet(get)).toEqual(get);
    expect(parseBlobChunk(chunk)).toEqual(chunk);
    expect(parseBlobAbsent({ type: 'blob-absent', v: 1, sha256: SHA })).toEqual({ type: 'blob-absent', v: 1, sha256: SHA });
  });

  it('refuses a sha256 that could be a path', () => {
    for (const sha256 of ['../../secret', `..${'a'.repeat(62)}`, 'A'.repeat(64), '', 5]) {
      expect(parseBlobGet({ ...get, sha256 })).toBeUndefined();
    }
  });

  it('refuses a wrong version, offset, extra field or type', () => {
    for (const bad of [{ ...get, v: 2 }, { ...get, offset: -1 }, { ...get, offset: 1.5 }, { ...get, path: 'x' }, { ...get, type: 'run' }, null, 'blob-get']) {
      expect(parseBlobGet(bad)).toBeUndefined();
    }
  });

  it('refuses a chunk whose data is longer than the chunk size allows', () => {
    const tooLong = 'A'.repeat(4 * Math.ceil(BLOB_CHUNK_BYTES / 3) + 4);
    expect(parseBlobChunk({ ...chunk, data: tooLong })).toBeUndefined();
    expect(parseBlobChunk({ ...chunk, data: 1 })).toBeUndefined();
    expect(parseBlobChunk({ ...chunk, size: -1 })).toBeUndefined();
  });
});
