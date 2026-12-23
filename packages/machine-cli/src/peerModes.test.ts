import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { peerModesFile, readPeerMode, recordPeerMode } from './peerModes.js';

// MACH-168 (b): the allow list mode a peer REPORTED in an answer of `requests-list`, kept on the admin machine so that `admin allow | block | cmd-alias | allow-set` can refuse a
// target in mode local BEFORE the passphrase. Display data (T-83): never read to authorize anything.

const UUID = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-peer-modes-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('peer modes record', () => {
  it('nothing recorded: unknown, no problem', () => {
    expect(readPeerMode(dir, UUID)).toEqual({ known: undefined });
  });

  it('records what the peer reported and reads it back with the time; a later answer replaces it', () => {
    recordPeerMode(dir, UUID, 'local', 1000);
    expect(readPeerMode(dir, UUID)).toEqual({ known: { mode: 'local', seenAt: 1000, source: 'machine requests' } });
    recordPeerMode(dir, UUID, 'admin', 2000);
    expect(readPeerMode(dir, UUID)).toEqual({ known: { mode: 'admin', seenAt: 2000, source: 'machine requests' } });
  });

  it('keeps one entry per machine and writes no secret', () => {
    recordPeerMode(dir, UUID, 'local', 1000);
    recordPeerMode(dir, '2b4e28ba-2fa1-4d3b-a3f4-0123456789ab', 'admin', 1001);
    const text = readFileSync(peerModesFile(dir), 'utf8');
    expect(Object.keys((JSON.parse(text) as { peers: object }).peers)).toHaveLength(2);
  });

  it('a damaged file is a problem with the fix, the mode stays unknown (never read as admin, never ignored silently)', () => {
    writeFileSync(peerModesFile(dir), '{not json');
    const r = readPeerMode(dir, UUID);
    expect(r.known).toBeUndefined();
    expect(r.problem).toContain(peerModesFile(dir));
    expect(r.problem).toContain('delete it');
    expect(() => recordPeerMode(dir, UUID, 'local', 1)).not.toThrow();
    expect(readPeerMode(dir, UUID).known?.mode).toBe('local');
  });
});
