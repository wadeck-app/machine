import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { signNoticeRecipients, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { readAllowSets } from './allowSetsStore.js';
import { startMachineDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import type { InboxTimer } from './inboxLoop.js';
import { installNoticeRecipients } from './noticeRecipientsStore.js';
import { cli, provision, acknowledgeSignedPolicies } from './testing.js';

// #388: a manifest may PROPOSE command alias definitions (`aliases`). The target stores the proposal and shows it; the admin reads each definition in full with the entries
// that use it and signs the entries AND the definitions they use in ONE v5 body; a definition no ticked entry uses is never added; a stale or conflicting one is refused.
// A: admin "desktop", B: target "laptop". The text of the definitions is the one of the owner's real machine.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
const SBX = '/usr/bin/sbx';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const okResult: RunResult = { exitCode: 0, stdout: 'done', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 4 };
const PROPOSING = {
  v: 1,
  name: 'flow remote',
  aliases: [
    { name: 'sbx', text: SBX },
    { name: 'flow', text: FLOW },
  ],
  entries: [
    { id: 'flow-status', text: '<@flow> status', for: '30d' },
    { id: 'flow-show', text: '<@flow> show <id:name>', for: '30d' },
    { id: 'sbx-list', text: '<@sbx> list', for: '30d' },
  ],
};

let root: string;
let a: string;
let b: string;
let address: string;
let passphrase: string;
let runs: RunOptions[];
const stoppers: Array<() => Promise<void>> = [];
const yes = async (): Promise<string> => 'y';
const pass = async (): Promise<string> => passphrase;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-allow-set-proposals-'));
  a = join(root, 'a');
  b = join(root, 'b');
  runs = [];
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'plain command' }]);
});
afterEach(async () => {
  acknowledgeSignedPolicies(false);
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

async function startTarget(): Promise<void> {
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, exec: { run: async (o) => (runs.push(o), okResult) }, log: () => undefined });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
  const key = await unlockAdminKey(a, pass);
  const pin = readAdminPin(b);
  installNoticeRecipients(b, signNoticeRecipients({ v: 1, adminKeyId: pin.adminKeyId, serial: 5, issuedAt: 5, recipients: [readMachine(a).uuid] }, key.privateKeyPkcs8), pin.adminPublicKey);
}

const file = (name: string, m: unknown): string => {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify(m));
  return path;
};
const send = (m: unknown, ...more: string[]) => cli(a, ['batch-allow', 'laptop', '--manifest', file('manifest.json', m), '--address', address, '--no-wake', '--shell', SHELL, ...more], undefined, { allowLoopbackPeers: true });
const statusOf = (m: unknown, ...more: string[]) => send(m, '--status', ...more);
const define = async (name: string, text: string): Promise<void> => {
  const out = join(root, `alias-${name}.json`);
  const r = await cli(a, ['admin', 'cmd-alias', 'set', 'laptop', name, text, '--out', out], pass, { ask: yes });
  expect(r.code, r.err).toBe(0);
  expect((await cli(b, ['policy', 'install', out])).code).toBe(0);
};
// A long line is wrapped at 100 columns in a block of `requests`: compare what a person reads, not where the line breaks.
const flat = (text: string): string => text.replace(/\s+/g, ' ');
const setId = (out: string): string => (JSON.parse(out) as { set: { id: string } }).set.id;

describe('machine batch-allow --check with proposed definitions (offline)', () => {
  it('accepts it, prints every definition in full, the entries that use it, and says the alias is defined by this manifest (no "not expanded")', async () => {
    const r = await cli(root, ['batch-allow', 'laptop', '--manifest', file('m.json', PROPOSING), '--check', '--shell', SHELL]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`<@flow> = ${JSON.stringify(FLOW)}`);
    expect(r.out).toContain(`<@sbx> = ${JSON.stringify(SBX)}`);
    expect(r.out).toContain('defined by this manifest');
    expect(r.out).toContain(`expands to: ${FLOW} status`);
    expect(r.out).not.toMatch(/not expanded/);
    const json = await cli(root, ['batch-allow', 'laptop', '--manifest', file('m.json', PROPOSING), '--check', '--shell', SHELL, '--json']);
    expect(JSON.parse(json.out)).toMatchObject({ valid: true, summary: { aliases: [{ name: 'flow', text: FLOW }, { name: 'sbx', text: SBX }] } });
  });

  it('an unknown subkey, a nested alias and a name that is not valid are refused with the fix', async () => {
    for (const aliases of [[{ name: 'flow', text: FLOW, extra: 1 }], [{ name: 'flow', text: '<@sbx> x' }], [{ name: 'Flow', text: FLOW }]]) {
      const r = await cli(root, ['batch-allow', 'laptop', '--manifest', file('bad.json', { ...PROPOSING, aliases }), '--check', '--shell', SHELL]);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/Fix:/);
    }
  });
});

describe('the target stores the proposal and shows it', () => {
  it('submit: stored with the definitions; the answer shows each definition in full with the entries that use it, and the expansion marked proposed', async () => {
    await startTarget();
    const r = await send(PROPOSING);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`<@flow> = ${JSON.stringify(FLOW)}`);
    expect(r.out).toMatch(/proposed/);
    expect(r.out).toContain(`expands to: ${FLOW} status`);
    expect(readAllowSets(b).sets).toHaveLength(1);
    expect(readAllowSets(b).sets[0]?.manifest).toMatchObject({ aliases: [{ name: 'flow', text: FLOW }, { name: 'sbx', text: SBX }] });
  });

  it('--json carries `proposed` on the entry and the definitions with the entries that use them', async () => {
    await startTarget();
    const r = await send(PROPOSING, '--json');
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { entries: Array<{ proposed?: string[]; expanded?: string }>; proposedAliases?: Array<{ name: string; text: string; usedBy: number[] }> };
    expect(doc.entries.map((e) => e.proposed)).toEqual([['flow'], ['flow'], ['sbx']]);
    expect(doc.proposedAliases).toEqual([
      { name: 'flow', text: FLOW, usedBy: [1, 2] },
      { name: 'sbx', text: SBX, usedBy: [3] },
    ]);
  });

  it('--status with no stored set previews it, creates nothing and says it is a preview', async () => {
    await startTarget();
    const r = await statusOf(PROPOSING);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/preview/i);
    expect(r.out).toContain(`<@flow> = ${JSON.stringify(FLOW)}`);
    expect(readAllowSets(b).sets).toHaveLength(0);
  });

  it('a definition for a name the target defines with ANOTHER text is refused (submit and --status), the fix is cmd-alias set, nothing stored', async () => {
    await startTarget();
    await define('flow', 'echo flow');
    for (const run of [() => send(PROPOSING), () => statusOf(PROPOSING)]) {
      const r = await run();
      expect(r.code).not.toBe(0);
      expect(r.err).toContain('machine admin cmd-alias set');
      expect(r.err).toContain('<@flow>');
    }
    expect(readAllowSets(b).sets).toHaveLength(0);
  });

  it('the same text as the target is a no-op: the entry reads as for a defined alias, nothing is proposed', async () => {
    await startTarget();
    await define('flow', FLOW);
    const r = await send({ ...PROPOSING, aliases: [{ name: 'flow', text: FLOW }], entries: [PROPOSING.entries[0]] }, '--json');
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { entries: Array<{ proposed?: string[]; expanded?: string }>; proposedAliases?: unknown };
    expect(doc.entries[0]?.proposed).toBeUndefined();
    expect(doc.entries[0]?.expanded).toBe(`${FLOW} status`);
    expect(doc.proposedAliases).toBeUndefined();
  });

  it('a manifest key this build does not know is refused before anything is sent (an older target refuses `aliases` the same way: update it first)', async () => {
    await startTarget();
    const r = await send({ ...PROPOSING, unknownKey: 1 });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/unknown key|not valid/);
  });
});

describe('the admin reads and signs the definitions with the entries', () => {
  it('requests shows each proposed definition in FULL with the entries that use it', async () => {
    await startTarget();
    const sent = await send(PROPOSING, '--json');
    expect(sent.code, sent.err).toBe(0);
    const listed = await cli(a, ['requests', 'laptop', '--address', address], pass, { allowLoopbackPeers: true });
    expect(listed.out).toContain(`<@flow> = ${JSON.stringify(FLOW)}`);
    expect(listed.out).toMatch(/used by entries? 1, 2/);
    expect(flat(listed.out)).toContain(`expands to: ${FLOW} status`);
  });

  it('allow-set --entries 1,2 signs the entries and ONLY the definition they use, in ONE v5 body; the unused <@sbx> is not added; the target then allows them', async () => {
    await startTarget();
    const sent = await send(PROPOSING, '--json');
    const id = setId(sent.out);
    const out = join(root, 'signed.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--entries', '1,2', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    // before the question: the definition in full, then the entries with their expansion
    expect(r.out).toContain(`+ alias <@flow> = ${JSON.stringify(FLOW)}`);
    expect(r.out).not.toContain('<@sbx> =');
    expect(r.out).toContain(`expands to: ${FLOW} status`);
    const signed = JSON.parse(readFileSync(out, 'utf8')) as SignedPolicy;
    expect(signed.body.v).toBe(5);
    expect(signed.body.aliases).toEqual([{ name: 'flow', text: FLOW }]);
    expect(signed.body.defaults.map((e) => (e as { command?: string; template?: string }).command ?? (e as { template?: string }).template)).toEqual(expect.arrayContaining(['<@flow> status', '<@flow> show <id:name>']));
    expect(signed.body.defaults.some((e) => JSON.stringify(e).includes('sbx'))).toBe(false);
    expect((await cli(b, ['policy', 'install', out])).code).toBe(0);
    const status = await statusOf(PROPOSING, '--json');
    expect((JSON.parse(status.out) as { entries: Array<{ state: string }> }).entries.map((e) => e.state)).toEqual(['allowed', 'allowed', 'declined']);
  });

  it('--all-entries adds both definitions, sorted', async () => {
    await startTarget();
    const id = setId((await send(PROPOSING, '--json')).out);
    const out = join(root, 'all.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--all-entries', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect((JSON.parse(readFileSync(out, 'utf8')) as SignedPolicy).body.aliases?.map((x) => x.name)).toEqual(['flow', 'sbx']);
  });

  it('an entry with no definition ticked (only the plain entry of a mixed set) signs no alias and stays version 1', async () => {
    await startTarget();
    const mixed = { ...PROPOSING, entries: [...PROPOSING.entries, { id: 'plain', text: 'plain two', for: '30d' }] };
    const id = setId((await send(mixed, '--json')).out);
    const out = join(root, 'plain.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--entries', '4', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    const signed = JSON.parse(readFileSync(out, 'utf8')) as SignedPolicy;
    expect(signed.body.aliases).toBeUndefined();
    expect(signed.body.v).toBe(1);
  });

  it('stale: the owner defined <@flow> with another text after the proposal: the entry is refused at signing with the fix, nothing is signed', async () => {
    await startTarget();
    const id = setId((await send(PROPOSING, '--json')).out);
    await define('flow', 'echo flow');
    // The admin machine reads the policy it last signed: the definition above updated it.
    const out = join(root, 'stale.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--entries', '1', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code).not.toBe(0);
    expect(r.err + r.out).toContain('machine admin cmd-alias set');
    expect(() => readFileSync(out, 'utf8')).toThrow();
  });
});

// D-alias-as-entry-row: an alias is allowable like a command, ALONE; an entry never comes before its alias (it is signed with it, or after it).
describe('allow-set --aliases: a definition signed alone', () => {
  it('requests lists an alias no entry uses as its own row, with the --aliases hint', async () => {
    await startTarget();
    await send({ ...PROPOSING, aliases: [...PROPOSING.aliases, { name: 'solo', text: '/bin/solo' }] });
    const listed = await cli(a, ['requests', 'laptop', '--address', address], pass, { allowLoopbackPeers: true });
    expect(flat(listed.out)).toContain('<@solo> = "/bin/solo" (used by no entry; tick it alone with --aliases)');
    expect(flat(listed.out)).toContain('--aliases <names>: also (or only) sign the proposed aliases above');
  });

  it('--aliases flow signs the definition with NO entry, in a v5 body; the entries are not declined (the set keeps waiting for the next step)', async () => {
    await startTarget();
    const id = setId((await send(PROPOSING, '--json')).out);
    const out = join(root, 'alone.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--aliases', 'flow', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`+ alias <@flow> = ${JSON.stringify(FLOW)}`);
    expect(r.out).toContain('ticked alone');
    expect(r.out).not.toContain('will be marked declined');
    const signed = JSON.parse(readFileSync(out, 'utf8')) as SignedPolicy;
    expect(signed.body.v).toBe(5);
    expect(signed.body.aliases).toEqual([{ name: 'flow', text: FLOW }]);
    expect(signed.body.defaults.some((e) => JSON.stringify(e).includes('flow'))).toBe(false);
    expect((await cli(b, ['policy', 'install', out])).code).toBe(0);
    // The entries still wait: they are allowed AFTER the alias.
    const status = await statusOf(PROPOSING, '--json');
    expect((JSON.parse(status.out) as { entries: Array<{ state: string }> }).entries.map((e) => e.state)).not.toContain('declined');
  });

  it('--entries 3 --aliases flow signs both definitions: the one the entry uses (sbx) and the one ticked alone (flow)', async () => {
    await startTarget();
    const id = setId((await send(PROPOSING, '--json')).out);
    const out = join(root, 'both.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--entries', '3', '--aliases', '<@flow>', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect((JSON.parse(readFileSync(out, 'utf8')) as SignedPolicy).body.aliases?.map((x) => x.name)).toEqual(['flow', 'sbx']);
  });

  it('a name the set does not propose is refused with the list of what it proposes, nothing signed', async () => {
    await startTarget();
    const id = setId((await send(PROPOSING, '--json')).out);
    const out = join(root, 'nope.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--aliases', 'nope', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/does not propose <@nope>.*<@flow>.*<@sbx>/s);
    expect(() => readFileSync(out, 'utf8')).toThrow();
  });

  it('--aliases with --deny is a usage error', async () => {
    await startTarget();
    const id = setId((await send(PROPOSING, '--json')).out);
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--deny', '--aliases', 'flow'], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/--deny.*--aliases/s);
  });
});
