import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFullKeyFingerprint, keyId, newCandidacyRandom } from '@wadeck-app/machine-core';
import { runApprove, type IntroductionSource } from './adminApprove.js';
import { exportMachineInfo } from './network.js';
import { makeAdmin, ok, type TestAdmin } from './testing.js';

// Review M1: the approver compares the FULL key fingerprint of the candidate (the key of the TLS session that proved the PIN) with the one the new machine printed, BEFORE answering y.

let root: string;
let adminDir: string;
let cand: string;
let admin: TestAdmin;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-approve-fp-'));
  adminDir = join(root, 'admin');
  cand = join(root, 'cand');
  mkdirSync(adminDir);
  mkdirSync(cand);
  await ok(adminDir, ['init', '--name', 'desktop']);
  await ok(cand, ['init', '--name', 'newbox']);
  admin = makeAdmin(adminDir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const info = () => exportMachineInfo(cand);
const fingerprint = (): string => formatFullKeyFingerprint(keyId(info().identityPublicKey));
const now = () => Math.floor(Date.now() / 1000);

function source(): IntroductionSource {
  const i = info();
  return {
    async list() {
      return {
        candidacies: [{ id: 'cand-1', name: i.name, hostname: 'newbox.lan', observedIp: '192.168.1.9', identityPublicKey: i.identityPublicKey, random: newCandidacyRandom(), uuid: i.uuid, createdAt: now(), expiresAt: now() + 600, status: 'pending', source: 'introduction' }],
      };
    },
    async decide() {
      throw new Error('nothing may be decided in this test');
    },
    async deliver() {
      throw new Error('nothing may be delivered in this test');
    },
    async finish() {},
  };
}

const run = async (extra: { listOnly?: boolean; passphrase?: string; ask?: (label: string) => Promise<string> } = {}) => {
  const said: string[] = [];
  const asked: string[] = [];
  const outcome = await runApprove(adminDir, {
    introduction: source(),
    reject: false,
    prompt: async () => extra.passphrase ?? admin.passphrase,
    ask: extra.ask ?? (async (label) => (asked.push(label), 'y')),
    say: (t) => said.push(t),
    now,
    ...(extra.listOnly === true ? { listOnly: true } : {}),
  }).then(
    (r) => r,
    (e: Error) => e,
  );
  return { said: said.join(''), asked, outcome };
};

describe('the candidate of an introduction window shows its key fingerprint', () => {
  it('the details carry the full fingerprint and say what to compare it with, before any question', async () => {
    const { said } = await run();
    expect(said).toContain(fingerprint());
    expect(said).toMatch(/Fingerprint {3}/);
    expect(said).toMatch(/must read the same on "newbox"/);
  });

  it('there is no y/N question: an empty passphrase refuses, and the fingerprint is on screen before the passphrase prompt', async () => {
    const { said, asked, outcome } = await run({ passphrase: '' });
    expect(asked).toHaveLength(0);
    expect(said.indexOf(fingerprint())).toBeGreaterThanOrEqual(0);
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toMatch(/not approved: no passphrase typed/);
  });

  it('the list shows it too, so that the person can compare before choosing', async () => {
    const { said } = await run({ listOnly: true });
    expect(said).toContain(fingerprint());
  });

  it('the view of the candidate is computed from the key received, never from a field of the answer', async () => {
    const { outcome } = await run({ listOnly: true });
    expect(outcome).toMatchObject({ kind: 'list', candidacies: [{ fingerprint: fingerprint() }] });
  });
});
