import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPolicyOp, generateSigningKeyPair, keyId, signPolicyOp } from '@wadeck-app/machine-core';
import { listOps, opFile, recordOp } from './opOutbox.js';

// The restrictions signed HERE and sent as ops: one small file per op, the input of `machine admin policy ops` (status, resend). Not a secret, never a base of anything.

const TARGET = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const key = generateSigningKeyPair();
const op = (now: number, id?: string, target = TARGET) =>
  signPolicyOp(buildPolicyOp({ target, adminKeyId: keyId(key.publicKey), signer: OTHER, now, items: [{ list: 'deny', shell: 'sh', text: 'reboot', action: 'put', expanded: 'reboot' }], ...(id === undefined ? {} : { id }) }), key.privateKeyPkcs8);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-outbox-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('op outbox', () => {
  it('lists nothing when nothing was signed, and never creates a directory by reading', () => {
    expect(listOps(dir, TARGET)).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('records an op under its target and lists them oldest first, per target', () => {
    const a = op(1_800_000_200);
    const b = op(1_800_000_100);
    const c = op(1_800_000_300, undefined, OTHER);
    for (const s of [a, b, c]) recordOp(dir, s);
    expect(listOps(dir, TARGET).map((s) => s.body.id)).toEqual([b.body.id, a.body.id]);
    expect(listOps(dir, OTHER).map((s) => s.body.id)).toEqual([c.body.id]);
    expect(opFile(dir, TARGET, a.body.id)).toContain(TARGET);
  });

  it('recording the same op again is a no-op; another content under the same id is refused loudly (ids are never reused)', () => {
    const a = op(1_800_000_000, 'AAAAAAAAAAAAAAAAAAAAAA');
    recordOp(dir, a);
    expect(() => recordOp(dir, a)).not.toThrow();
    const other = op(1_800_000_001, 'AAAAAAAAAAAAAAAAAAAAAA');
    expect(() => recordOp(dir, other)).toThrow(/already holds a different restriction with the id AAAAAAAAAAAAAAAAAAAAAA/);
  });

  it('a file that is not an op is an error naming the file and the fix, never skipped', () => {
    const a = op(1_800_000_000);
    recordOp(dir, a);
    const bad = join(dir, 'policies', 'ops', TARGET, 'BBBBBBBBBBBBBBBBBBBBBB.json');
    writeFileSync(bad, '{"body":{}}');
    expect(() => listOps(dir, TARGET)).toThrow(new RegExp(`${bad.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}.*not a valid restriction.*move it aside`, 's'));
  });

  it('a file that cannot be parsed names the file', () => {
    mkdirSync(join(dir, 'policies', 'ops', TARGET), { recursive: true });
    writeFileSync(join(dir, 'policies', 'ops', TARGET, 'CCCCCCCCCCCCCCCCCCCCCC.json'), '{nope');
    expect(() => listOps(dir, TARGET)).toThrow(/CCCCCCCCCCCCCCCCCCCCCC\.json.*not valid JSON/);
  });
});
