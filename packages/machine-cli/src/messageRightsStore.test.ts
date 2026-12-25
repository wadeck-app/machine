import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId, signMessageRights, type MessageRightsBody } from '@wadeck-app/machine-core';
import { installMessageRights, readMessageRights } from './messageRightsStore.js';

const ORIGIN = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const RECEIVER = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'machine-mrstore-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const admin = generateSigningKeyPair();
const body = (serial: number, topic = 'task'): MessageRightsBody => ({ v: 1, adminKeyId: keyId(admin.publicKey), serial, issuedAt: 1_800_000_000, rights: [{ receiver: RECEIVER, origin: ORIGIN, topics: [topic] }] });

describe('installMessageRights', () => {
  it('writes, then says already-installed for the same bytes and not-newer for another content at an old or equal serial', () => {
    const first = signMessageRights(body(10), admin.privateKeyPkcs8);
    expect(installMessageRights(dir, first, admin.publicKey)).toEqual({ changed: true });
    expect(installMessageRights(dir, first, admin.publicKey)).toEqual({ changed: false, reason: 'already-installed' });
    expect(installMessageRights(dir, signMessageRights(body(10, 'other'), admin.privateKeyPkcs8), admin.publicKey)).toEqual({ changed: false, reason: 'not-newer' });
    expect(installMessageRights(dir, signMessageRights(body(9), admin.privateKeyPkcs8), admin.publicKey)).toEqual({ changed: false, reason: 'not-newer' });
    expect(readMessageRights(dir, admin.publicKey)).toEqual(first);
  });
});
