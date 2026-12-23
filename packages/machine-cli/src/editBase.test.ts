import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signPolicy, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { runAllow } from './adminAllow.js';
import { runBlock } from './adminBlock.js';
import { runCmdAlias } from './adminCmdAlias.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { recordPeerMode } from './peerModes.js';
import { policyRecordFile, readPolicyRecord } from './policyRecord.js';
import { fakeTarget, policyAnswer, provision, targetHoldingCache, type FakeTarget } from './testing.js';

// MACH-174 C: `admin allow | block | cmd-alias` build on the policy READ from the target, with one unlock before the read; a target that cannot be read is never a dead end and
// never an automatic fallback (D-193-1). Fakes only: the target is an injected peer, the delivery a stub.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const now = (): number => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let passphrase: string;
let uuid: string;
let privateKey: Uint8Array;
let template: SignedPolicy['body'];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-editbase-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  uuid = readMachine(b).uuid;
  recordPeerMode(a, uuid, 'admin', 1);
  privateKey = (await unlockAdminKey(a, async () => passphrase)).privateKeyPkcs8;
  template = (readPolicyRecord(a, uuid, readAdminPin(a).adminPublicKey) as SignedPolicy).body;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What the target enforces now: the policy of the cache moved on to `version` (this machine did not see it). */
const atVersion = (version: number, command = 'echo moved'): SignedPolicy => signPolicy({ ...template, version, baseVersion: version - 1, defaults: [{ shell: SHELL, command }] } as SignedPolicy['body'], privateKey);
const delivered = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: uuid, toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 5 }] });

interface Run {
  events: string[];
  said: string[];
  details: string[];
  sent: SignedPolicy[];
}
function setup(target: FakeTarget, answers: string[] = ['y']): { run: Run; common: Record<string, unknown> } {
  const run: Run = { events: [], said: [], details: [], sent: [] };
  const common = {
    reference: 'laptop',
    prompt: async () => (run.events.push('passphrase'), passphrase),
    ask: async (label: string) => (run.events.push(`ask:${label.slice(0, 12)}`), answers.shift() ?? 'y'),
    say: (t: string) => void run.said.push(t),
    detail: (t: string) => void run.details.push(t),
    now,
    audit: async () => undefined,
    distribute: async (input: { policy?: unknown }) => {
      run.events.push('distribute');
      return delivered();
    },
    withSession: target.runner,
  };
  return { run, common };
}
const bodyOfDocument = (file: string): SignedPolicy['body'] => (JSON.parse(readFileSync(file, 'utf8')) as SignedPolicy).body;

describe('an edit of another machine is built on the policy read from it', () => {
  it('the target is at 55 while the copy here says 1: the document is built on 55, with ONE passphrase asked BEFORE the question', async () => {
    const target = fakeTarget((frame) => policyAnswer(frame, atVersion(55)));
    const { run, common } = setup(target);
    const out = join(root, 'out.json');
    const r = await runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL, out } as never);
    expect(r).toMatchObject({ kind: 'signed', version: 56 });
    expect(bodyOfDocument(out)).toMatchObject({ version: 56, baseVersion: 55 });
    expect(run.events.filter((e) => e === 'passphrase')).toHaveLength(1);
    expect(run.events.indexOf('passphrase')).toBeLessThan(run.events.findIndex((e) => e.startsWith('ask:')));
    // The copy held here became what was read (55), then the acknowledged 56.
    expect(run.details.join('\n')).toMatch(/read the policy of laptop from it: version 55/);
    expect(run.details.join('\n')).toMatch(/version 55 -> 56/);
    // The signed document keeps the entry read from the target and adds the new one.
    expect((bodyOfDocument(out).defaults as { command?: string }[]).map((e) => e.command)).toEqual(['echo moved', 'echo new']);
  });

  it('the answer is checked: a document signed by another key is refused and nothing is signed', async () => {
    const forged = { ...atVersion(9), signature: atVersion(9, 'echo other').signature };
    const { run, common } = setup(fakeTarget((frame) => policyAnswer(frame, forged)));
    await expect(runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL } as never)).rejects.toThrow(/valid signature of the admin key.*Nothing was signed/s);
    expect(run.events).not.toContain('distribute');
    expect(run.events.filter((e) => e.startsWith('ask:'))).toEqual([]);
  });

  it('a target in mode local read from itself is refused with the fix, after the one passphrase that signed the read', async () => {
    const { run, common } = setup(fakeTarget((frame) => policyAnswer(frame, undefined, { mode: 'local', version: 3, highestSeen: 3 })));
    await expect(runBlock(a, { ...common, mode: 'block', command: 'rm', shell: SHELL } as never)).rejects.toThrow(/machine policy delegate/);
    expect(run.events.filter((e) => e === 'passphrase')).toHaveLength(1);
    expect(run.events).not.toContain('distribute');
  });

  it('block and cmd-alias also read the target first and sign on what they read', async () => {
    const t1 = fakeTarget((frame) => policyAnswer(frame, atVersion(7)));
    const s1 = setup(t1);
    const out1 = join(root, 'block.json');
    await runBlock(a, { ...s1.common, mode: 'block', command: 'rm -rf', shell: SHELL, out: out1 } as never);
    expect(bodyOfDocument(out1)).toMatchObject({ version: 8, baseVersion: 7 });
    const t2 = fakeTarget((frame) => policyAnswer(frame, atVersion(20)));
    const s2 = setup(t2);
    const out2 = join(root, 'alias.json');
    await runCmdAlias(a, { ...s2.common, mode: 'set', name: 'say', text: 'echo hi', out: out2 } as never);
    expect(bodyOfDocument(out2)).toMatchObject({ version: 21, baseVersion: 20 });
    expect(s1.run.events.filter((e) => e === 'passphrase')).toHaveLength(1);
    expect(s2.run.events.filter((e) => e === 'passphrase')).toHaveLength(1);
  });

  it('with no way to read the target the command fails loudly, it never falls back to the copy', async () => {
    const { common } = setup(fakeTarget(() => undefined));
    await expect(runAllow(a, { ...common, withSession: undefined, mode: 'allow', command: 'echo new', shell: SHELL } as never)).rejects.toThrow(/internal error: no way to read the policy of "laptop".*nothing was signed/);
  });
});

describe('a target that cannot be read is never a dead end and never an automatic fallback', () => {
  it('unreachable: said, an explicit question, then the passphrase; yes signs on the last verified copy with the way to re-sign', async () => {
    const target = targetHoldingCache(a, uuid, false);
    const { run, common } = setup(target, ['y', 'y']);
    const out = join(root, 'offline.json');
    const r = await runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL, out } as never);
    expect(r).toMatchObject({ kind: 'signed', version: 2 });
    const text = run.said.join('');
    expect(text).toMatch(/laptop cannot be reached \(connect timed out\)\. Nothing is signed yet/);
    expect(text).toMatch(/the last verified copy held here is version 1/);
    expect(text).toMatch(/REFUSES the document \(stale-base.*`machine admin policy refresh laptop`/s);
    expect(text).toMatch(/signed on the last verified copy \(version 1\), laptop was not read/);
    // The explicit question comes BEFORE the passphrase, and it is the first question.
    expect(run.events.slice(0, 2)).toEqual(['ask:Sign on the ', 'passphrase']);
    expect(bodyOfDocument(out)).toMatchObject({ version: 2, baseVersion: 1 });
  });

  it('unreachable and the answer is no: nothing is asked, signed or sent, and the next step is named', async () => {
    const { run, common } = setup(targetHoldingCache(a, uuid, false), ['n']);
    await expect(runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL } as never)).rejects.toThrow(/laptop was not read and nothing was signed.*machine wake laptop/s);
    expect(run.events).toEqual(['ask:Sign on the ']);
  });

  it('unreachable and no verified copy: the choice says version 0 in plain words and the review repeats it', async () => {
    rmSync(policyRecordFile(a, uuid));
    rmSync(join(a, 'policies', `${uuid}.confirmed.json`));
    const { run, common } = setup(targetHoldingCache(a, uuid, false), ['y', 'y']);
    const r = await runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL, out: join(root, 'none.json') } as never);
    expect(r).toMatchObject({ kind: 'signed', version: 1 });
    expect(run.said.join('')).toMatch(/there is no verified copy held here: it would be built from nothing \(version 0, empty\)/);
    expect(run.said.join('')).toMatch(/holds no verified copy of laptop's policy: building on version 0/);
  });

  it('an older build (it does not know policy-read) says so with the update and offers the same explicit choice', async () => {
    const target = fakeTarget(() => ({ type: 'refused', reason: 'unknown-message', message: 'only run' }));
    const { run, common } = setup(target, ['y', 'y']);
    const r = await runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL, out: join(root, 'old.json') } as never);
    expect(r).toMatchObject({ kind: 'signed', version: 2 });
    expect(run.said.join('')).toMatch(/laptop runs a build that cannot tell its policy.*machine cli update/s);
    // One passphrase for the failed read and the signature.
    expect(run.events.filter((e) => e === 'passphrase')).toHaveLength(1);
  });

  it('a refusal of what the target answered (a restored target) is NOT offered as a choice', async () => {
    const { run, common } = setup(fakeTarget((frame) => policyAnswer(frame, atVersion(9), { highestSeen: 12 })));
    await expect(runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL } as never)).rejects.toThrow(/already applied version 12/);
    expect(run.events.filter((e) => e.startsWith('ask:'))).toEqual([]);
  });

  it('a damaged copy is said when the choice is made on it, never silent', async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(policyRecordFile(a, uuid), '{ broken');
    const { run, common } = setup(targetHoldingCache(a, uuid, false), ['y', 'y']);
    await runAllow(a, { ...common, mode: 'allow', command: 'echo new', shell: SHELL, out: join(root, 'damaged.json') } as never);
    expect(run.said.join('')).toMatch(/\[warn\] .*is not a valid policy record/);
    expect(existsSync(join(root, 'damaged.json'))).toBe(true);
  });
});
