import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureOpsCapability } from './opsCapabilityProbe.js';
import { fakePeer, olderBuildReply, opStatusReply } from './opsTesting.js';
import { noteOpsLevel, opsCapabilityFile, readOpsCapability } from './opsCapabilityStore.js';

// Before a restriction goes out as an op, this machine must KNOW the target holds ops (an older build deletes an unknown document kind from the relay unread). The
// record is positive knowledge only; when it is missing or says "no", the target is asked with the unsigned `op-status` (no passphrase, no read), and the answer is recorded.

const UUID = '11111111-1111-4111-8111-111111111111';
const target = { uuid: UUID, name: 'laptop' };
const NOW = 1_800_000_000;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-capprobe-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('ensureOpsCapability', () => {
  it('a recorded level is trusted: no connection at all (the machine may be asleep)', async () => {
    noteOpsLevel(dir, { target: UUID, level: 1, source: 'policy-read', now: NOW - 10 });
    const peer = fakePeer(opStatusReply(), false);
    const r = await ensureOpsCapability(dir, { target, withSession: peer.runner, now: NOW });
    expect(r).toMatchObject({ kind: 'capable', level: 1, asked: false });
    expect(peer.sessions).toBe(0);
  });

  it('nothing recorded: asks with op-status (a random id, no secret), records the level as learned from op-status, and is capable', async () => {
    const peer = fakePeer(opStatusReply({ opsLevel: 1 }));
    const r = await ensureOpsCapability(dir, { target, withSession: peer.runner, now: NOW });
    expect(r).toMatchObject({ kind: 'capable', level: 1, asked: true });
    expect(peer.frames).toHaveLength(1);
    expect(peer.frames[0]).toMatchObject({ type: 'op-status' });
    expect(peer.frames[0].ids).toHaveLength(1);
    expect(readOpsCapability(dir).targets[UUID]).toEqual({ level: 1, source: 'op-status', at: NOW });
  });

  it('a target that answers level 0 (no hard links) is recorded and NOT capable, with the cause', async () => {
    const peer = fakePeer(opStatusReply({ opsLevel: 0 }));
    const r = await ensureOpsCapability(dir, { target, withSession: peer.runner, now: NOW });
    expect(r.kind).toBe('not-capable');
    expect(r.kind === 'not-capable' && r.message).toMatch(/level 0/);
    expect(readOpsCapability(dir).targets[UUID]?.level).toBe(0);
  });

  it('an older build refuses op-status: not capable, peer-too-old with the update advice, and NOTHING is recorded (positive knowledge only)', async () => {
    const peer = fakePeer(olderBuildReply);
    const r = await ensureOpsCapability(dir, { target, withSession: peer.runner, now: NOW });
    expect(r).toMatchObject({ kind: 'not-capable', reason: 'peer-too-old' });
    expect(r.kind === 'not-capable' && r.message).toMatch(/machine cli update/);
    expect(readOpsCapability(dir).targets).toEqual({});
  });

  it('a recorded "not capable" is asked again (the machine may have been updated since): the new answer replaces it', async () => {
    noteOpsLevel(dir, { target: UUID, level: 0, source: 'op-status', now: NOW - 100 });
    const peer = fakePeer(opStatusReply({ opsLevel: 1 }));
    const r = await ensureOpsCapability(dir, { target, withSession: peer.runner, now: NOW });
    expect(r).toMatchObject({ kind: 'capable', asked: true });
    expect(readOpsCapability(dir).targets[UUID]?.level).toBe(1);
  });

  it('unreachable and not known capable: says so (the caller falls back to the whole policy path, which wakes and asks)', async () => {
    const peer = fakePeer(opStatusReply(), false);
    const r = await ensureOpsCapability(dir, { target, withSession: peer.runner, now: NOW });
    expect(r).toMatchObject({ kind: 'unreachable', error: 'connect timed out' });
    expect(readOpsCapability(dir).targets).toEqual({});
  });

  it('a damaged record is an error that names the file, never read as "nobody is capable"', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(opsCapabilityFile(dir), '{nope');
    await expect(ensureOpsCapability(dir, { target, withSession: fakePeer(opStatusReply()).runner, now: NOW })).rejects.toThrow(/ops-capability\.json/);
  });
});
