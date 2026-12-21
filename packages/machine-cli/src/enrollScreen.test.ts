import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { finalCode, newCandidacyRandom } from '@wadeck-app/machine-core';
import { completeDraft } from './approvalDraft.js';
import { enroll } from './join.js';
import { readMachine } from './identity.js';
import { readAdminPin } from './admin.js';
import { exportMachineInfo } from './network.js';
import type { CandidacyState } from './relayStore.js';
import { buildApproval, cliRaw, makeAdmin } from './testing.js';

// The security-code step of `join`, text for text. NO socket, NO relay: the approval is built in memory and the io is injected.

let root: string;
let cand: string;
let adminDir: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-enroll-screen-'));
  cand = join(root, 'cand');
  adminDir = join(root, 'admin');
  mkdirSync(cand);
  mkdirSync(adminDir);
  const init = await cliRaw(cand, ['init', '--name', 'laptop']);
  if (init.code !== 0) throw new Error(init.err);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('security code step: exact screen', () => {
  it('the code on its own line, then the key it pins and a one-line question', async () => {
    const admin = makeAdmin(adminDir);
    const random = newCandidacyRandom();
    const info = exportMachineInfo(cand);
    const approval = completeDraft(await buildApproval(admin, cand), random);
    const now = Math.floor(Date.now() / 1000);
    const state: CandidacyState = { v: 1, id: 'x', random, name: info.name, identityPublicKey: info.identityPublicKey, createdAt: now, expiresAt: now + 900, uuid: info.uuid, approval, approvalReceivedAt: now };
    const out: string[] = [];
    const asked: string[] = [];
    await enroll(cand, state, info, { say: (t) => out.push(t), ask: async (l) => (asked.push(l), 'y') });
    const code = finalCode(info.identityPublicKey, admin.adminPublicKey, random);
    expect(readMachine(cand).name).toBe('laptop');
    expect(out.join('')).toBe(`\n      Security code   ${code}\n\n`);
    expect(asked).toEqual([`  This pins the admin key ${admin.adminKeyId}.\n  Same code on the admin machine?   [y/N] `]);
  });

  it('introduction path (user decision 2026-12-21): no security code shown, no question, the admin key is pinned at once', async () => {
    const admin = makeAdmin(adminDir);
    const random = newCandidacyRandom();
    const info = exportMachineInfo(cand);
    const approval = completeDraft(await buildApproval(admin, cand), random);
    const now = Math.floor(Date.now() / 1000);
    const state: CandidacyState = { v: 1, id: 'x', random, name: info.name, identityPublicKey: info.identityPublicKey, createdAt: now, expiresAt: now + 900, uuid: info.uuid, approval, approvalReceivedAt: now };
    const out: string[] = [];
    await enroll(cand, state, info, {
      say: (t) => out.push(t),
      ask: async (l) => {
        throw new Error(`no question may be asked, got: ${l}`);
      },
      authenticatedIntroduction: true,
    });
    expect(out.join('')).toBe('');
    expect(readAdminPin(cand).adminKeyId).toBe(admin.adminKeyId);
  });
});
