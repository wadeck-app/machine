import { generateSigningKeyPair, keyId, signPolicy as coreSignPolicy, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { prepareBatch, type AllowContext } from './allowFlow.js';

// MACH-257: the batch with renewals (a copy of the loop of nextPolicyBodyMany) reads the cap from the body and gives the actionable message.

const NOW = Math.floor(Date.now() / 1000);
const SELF = '22222222-2222-4222-8222-222222222222';
const admin = generateSigningKeyPair();
const ADMIN_KEY_ID = keyId(admin.publicKey);

const list = (n: number): PolicyBody['defaults'] => Array.from({ length: n }, (_, i) => ({ shell: 'sh' as const, command: `echo ${i}` }));
const signed = (defaults: PolicyBody['defaults'], cap?: number): SignedPolicy =>
  coreSignPolicy({ v: cap === undefined ? 1 : 7, target: SELF, version: 2, baseVersion: 1, adminKeyId: ADMIN_KEY_ID, issuedAt: NOW - 60, notBefore: NOW - 60, notAfter: NOW + 86400, defaults, peers: {}, ...(cap === undefined ? {} : { maxEntriesPerList: cap }) }, admin.privateKeyPkcs8);
const context = (current: SignedPolicy): AllowContext => ({ ok: true, target: { uuid: SELF, name: 'thinkcentre' }, toSelf: true, policyMode: 'admin', adminKeyId: ADMIN_KEY_ID, adminPublicKey: admin.publicKey, current, source: 'installed on this machine', delivery: 'install' });
const entries = [
  { shell: 'sh', command: 'echo 0', renewal: { entry: 'echo 0', typed: false, own: false } },
  { shell: 'sh', command: 'fresh 1' },
  { shell: 'sh', command: 'fresh 2' },
];

describe('prepareBatch with a renewal: the cap of the policy', () => {
  it('499 entries + 2 new = 501 under the default cap: the actionable message, with the machine named', async () => {
    await expect(prepareBatch([{ context: context(signed(list(499))), entries }], { times: '2' }, NOW)).rejects.toThrow(/on "thinkcentre": the list would hold 501 entries and a policy list holds at most 500: raise the cap with machine admin allow thinkcentre --max-entries <n>.*--remove --index <n>,<n>.*Nothing was signed/);
  });

  it('the same batch fits under a cap of 600 carried by the policy, and the body keeps it', async () => {
    const [plan] = await prepareBatch([{ context: context(signed(list(499), 600)), entries }], { times: '2' }, NOW);
    expect(plan?.body).toMatchObject({ v: 7, maxEntriesPerList: 600 });
    expect(plan?.body?.defaults).toHaveLength(501);
  });
});
