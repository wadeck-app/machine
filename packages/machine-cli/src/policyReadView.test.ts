import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair, keyId, signPolicy, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { modeFileContent, policyFiles, policyModeFile } from './policyMode.js';
import { readPolicyForRead } from './policyReadView.js';

// What the daemon answers to a `policy-read`: the policy line in force, read from the files the daemon itself enforces.

const SELF = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const NOW = 1_800_000_000;
const admin = generateSigningKeyPair();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'policy-read-view-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function policy(version: number, command = 'echo hi', deny?: boolean): SignedPolicy {
  const body: PolicyBody = {
    v: deny === true ? 4 : 1,
    target: SELF,
    version,
    baseVersion: version - 1,
    adminKeyId: keyId(admin.publicKey),
    issuedAt: NOW,
    notBefore: NOW - 10,
    notAfter: NOW + 1000,
    defaults: [{ shell: 'sh', command }],
    peers: {},
    ...(deny === true ? { deny: [{ shell: 'sh', command: 'rm -rf x' }] } : {}),
  };
  return signPolicy(body, admin.privateKeyPkcs8);
}
const put = (file: string, value: unknown): void => writeFileSync(file, `${JSON.stringify(value)}\n`);
const state = (version: number, highestSeen: number, mode: 'admin' | 'local' = 'admin'): void => put(policyFiles(dir, mode).state, { v: 1, version, highestSeen });

describe('readPolicyForRead', () => {
  it('a machine that never had a policy is version 0 without a document', () => {
    expect(readPolicyForRead(dir)).toEqual({ mode: 'admin', version: 0, highestSeen: 0 });
  });

  it('returns the signed document of the admin line with its counters', () => {
    const signed = policy(3);
    put(policyFiles(dir, 'admin').policy, signed);
    state(3, 4);
    expect(readPolicyForRead(dir)).toEqual({ mode: 'admin', version: 3, highestSeen: 4, document: signed });
  });

  it('takes the higher version of the two files (a list with blocks is stored apart)', () => {
    put(policyFiles(dir, 'admin').policy, policy(3));
    const withBlocks = policy(4, 'echo hi', true);
    put(policyFiles(dir, 'admin').denyPolicy, withBlocks);
    state(4, 4);
    expect(readPolicyForRead(dir)).toMatchObject({ version: 4, document: withBlocks });
  });

  it('a machine in mode local answers its mode and counters without a document', () => {
    const local = generateSigningKeyPair();
    writeFileSync(policyModeFile(dir), modeFileContent({ mode: 'local', localPublicKey: local.publicKey, localKeyId: keyId(local.publicKey), since: NOW }));
    put(policyFiles(dir, 'local').policy, policy(9));
    state(9, 9, 'local');
    expect(readPolicyForRead(dir)).toEqual({ mode: 'local', version: 9, highestSeen: 9 });
  });

  it('throws naming the file and the fix when the document is not the announced version', () => {
    put(policyFiles(dir, 'admin').policy, policy(3));
    state(5, 5);
    expect(() => readPolicyForRead(dir)).toThrow(/policy\.json.*version 3.*5.*machine policy install/s);
  });

  it('throws naming the file and the fix when the state says a version but no file exists', () => {
    state(2, 2);
    expect(() => readPolicyForRead(dir)).toThrow(/no policy file.*machine policy install/s);
  });

  it('throws naming the file when a policy file is not a valid policy', () => {
    writeFileSync(policyFiles(dir, 'admin').policy, '{"body": 1}');
    state(1, 1);
    expect(() => readPolicyForRead(dir)).toThrow(/policy\.json is not a valid policy.*machine policy install/s);
  });
});
