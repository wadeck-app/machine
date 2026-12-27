import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair, keyId, nextPolicyBody, signPolicy, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordInstalled, recordPending } from './policyRecord.js';
import { signedHereRows } from './signedHere.js';

// What `machine requests` lists under SIGNED HERE: the policies this machine signed for others, from its own records (cache = installed, pending = signed and not confirmed) and its audit log.

const THINK = '22222222-2222-4222-8222-222222222222';
const MAC = '33333333-3333-4333-8333-333333333333';
const admin = generateSigningKeyPair();
const NOW = 1_800_000_000;
let dir: string;

const policy = (target: string, version: number): SignedPolicy => {
  let current: SignedPolicy | undefined;
  for (let v = 1; v <= version; v++) {
    const edit = nextPolicyBody(current?.body, { target, adminKeyId: keyId(admin.publicKey), now: NOW }, { kind: 'allow', entry: { shell: 'sh', command: `echo ${v}` } });
    if (!edit.changed) {
      throw new Error('no change');
    }
    current = signPolicy(edit.body, admin.privateKeyPkcs8);
  }
  return current as SignedPolicy;
};
// The real shape of a line of the audit log: { seq, prev, entry, hash }.
const audit = (...entries: Array<Record<string, unknown>>): void => writeFileSync(join(dir, 'audit.log'), entries.map((e, seq) => JSON.stringify({ seq, prev: '0', entry: { ts: '2026-12-24T10:00:00.000Z', event: 'admin-policy-signed', ...e }, hash: 'h' })).join('\n') + '\n');
const names = (uuid: string): string => ({ [THINK]: 'thinkcentre', [MAC]: 'mac-m2' })[uuid] ?? uuid;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'signed-here-')); mkdirSync(join(dir, 'policies')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('signedHereRows', () => {
  it('nothing signed for another machine: no row (the section is not printed)', () => {
    expect(signedHereRows(dir, admin.publicKey, names)).toEqual([]);
  });

  it('a policy the target confirmed is Installed (the cache); no pending', () => {
    recordInstalled(dir, policy(MAC, 3));
    audit({ target: MAC, version: 3, delivery: 'acknowledged' });
    expect(signedHereRows(dir, admin.publicKey, names)).toEqual([{ machine: 'mac-m2', installedVersion: 3 }]);
  });

  it('a pending policy whose delivery failed is Not delivered with the cause of the audit line, and the installed version stays shown', () => {
    recordInstalled(dir, policy(THINK, 5));
    recordPending(dir, policy(THINK, 6));
    audit({ target: THINK, version: 5, delivery: 'acknowledged' }, { target: THINK, version: 6, delivery: 'failed', cause: 'thinkcentre refused the document (unverified)' });
    expect(signedHereRows(dir, admin.publicKey, names)).toEqual([{ machine: 'thinkcentre', installedVersion: 5, pendingVersion: 6, pendingState: 'not-delivered', cause: 'thinkcentre refused the document (unverified)' }]);
  });

  it('offline is Not delivered too; a cause missing from the line says so instead of inventing one', () => {
    recordPending(dir, policy(THINK, 1));
    audit({ target: THINK, version: 1, delivery: 'offline' });
    expect(signedHereRows(dir, admin.publicKey, names)).toEqual([{ machine: 'thinkcentre', pendingVersion: 1, pendingState: 'not-delivered', cause: 'the audit line gives no cause' }]);
  });

  it('kept by the relay, handed over, or no audit line: Signed (not confirmed yet)', () => {
    recordPending(dir, policy(THINK, 2));
    recordPending(dir, policy(MAC, 1));
    audit({ target: THINK, version: 2, delivery: 'inbox' });
    const rows = signedHereRows(dir, admin.publicKey, names);
    expect(rows).toEqual([
      { machine: 'mac-m2', pendingVersion: 1, pendingState: 'signed' },
      { machine: 'thinkcentre', pendingVersion: 2, pendingState: 'signed' },
    ]);
  });

  it('a record that cannot be read is said, with the file and the way out, never skipped', () => {
    writeFileSync(join(dir, 'policies', `${THINK}.pending.json`), '{not json');
    expect(() => signedHereRows(dir, admin.publicKey, names)).toThrow(/pending policy.*refresh/s);
  });
});
