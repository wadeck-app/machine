import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rightFor, type SignedMessageRights } from '@wadeck-app/machine-core';
import { readAdminPin } from './admin.js';
import { runMessageRights, type MessageRightsOptions } from './adminMessageRights.js';
import { messageRightsFile, readMessageRights } from './messageRightsStore.js';
import { adminMachineIdentity, type DistributionReport } from './distribute.js';
import { cli, provision } from './testing.js';

// `machine admin message-rights`: the admin-signed manifest of who may send which topic to whom (no K). Every signed change is then sent to the other machines (a fake delivery here). Fakes only.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

let root: string;
let a: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-msgrights-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

let clock = 1_800_000_000;
const report = (over: Partial<DistributionReport> = {}): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, ...over });
/** What the fake delivery was given, and the report it answers (default: laptop took it directly). */
let sent: SignedMessageRights[];
let answer: () => DistributionReport;
beforeEach(() => {
  sent = [];
  answer = () => report({ direct: [{ toUuid: 'u', toName: 'laptop', kind: 'message-rights', outcome: 'installed', ms: 5 }] });
});
function run(action: MessageRightsOptions['action'], extra: Partial<MessageRightsOptions> = {}) {
  const said: string[] = [];
  const done = runMessageRights(a, {
    action,
    prompt: async () => passphrase,
    say: (t) => void said.push(t),
    now: () => (clock += 10),
    distribute: async (_configDir, signed) => (sent.push(signed), answer()),
    ...extra,
  });
  return { done, said };
}
const held = () => readMessageRights(a, readAdminPin(a).adminPublicKey);

describe('machine admin message-rights', () => {
  it('allow with no manifest signs a body with no k at all (machine has no K)', async () => {
    const result = await run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    expect(result.out).toContain('desktop may send task to laptop');
    expect(held()?.body).not.toHaveProperty('k');
    expect(JSON.stringify(result.signed?.body)).not.toContain('"k"');
    const remove = await run({ kind: 'remove', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    expect(remove.out).toContain('no longer send');
    expect(held()?.body).not.toHaveProperty('k');
  });

  it('allow: signs, stores, and rightFor reads the stored manifest', async () => {
    const r = run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' });
    const result = await r.done;
    expect(r.said.join('')).toBe('Signing...\n');
    expect(result.out).toContain('desktop may send task to laptop');
    expect(sent.at(-1)).toEqual(result.signed);
    const signed = held();
    expect(signed?.body).not.toHaveProperty('k');
    const self = adminMachineIdentity(a);
    const laptop = signed?.body.rights[0]?.receiver ?? '';
    expect(signed?.body.rights).toEqual([{ receiver: laptop, origin: self?.uuid, topics: ['task'] }]);
    expect(rightFor(signed?.body, self?.uuid ?? '', 'task', laptop)).toEqual({ ok: true });
    expect(signed?.body.serial).toBeGreaterThan(0);
  });

  it('the k verb is gone: it is a usage error, nothing is signed', async () => {
    const r = await cli(a, ['admin', 'message-rights', 'k', '2'], async () => passphrase);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('machine admin message-rights --list');
    expect(existsSync(messageRightsFile(a))).toBe(false);
  });

  it('remove drops the right; removing an absent right says so without signing', async () => {
    await run({ kind: 'allow', topic: 'task', origin: 'laptop', receiver: 'desktop' }).done;
    const serial = held()?.body.serial ?? 0;
    const same = await run({ kind: 'remove', topic: 'other', origin: 'laptop', receiver: 'desktop' }).done;
    expect(same.out).toContain('nothing changed');
    expect(held()?.body.serial).toBe(serial);
    await run({ kind: 'remove', topic: 'task', origin: 'laptop', receiver: 'desktop' }).done;
    expect(held()?.body.rights).toEqual([]);
    expect(held()?.body.serial).toBeGreaterThan(serial);
  });

  it('an unknown machine or a bad topic is refused with the fix, nothing is signed', async () => {
    await expect(run({ kind: 'allow', topic: 'task', origin: 'ghost', receiver: 'laptop' }).done).rejects.toThrow(/ghost/);
    await expect(run({ kind: 'allow', topic: 'Task!', origin: 'desktop', receiver: 'laptop' }).done).rejects.toThrow(/topic/);
  });

  it('--list reads without a passphrase and says when nothing is held', async () => {
    const none = await run({ kind: 'list' }, { prompt: async () => { throw new Error('no passphrase expected'); } }).done;
    expect(none.out).toContain('no message-rights manifest');
    expect(none.out).not.toMatch(/\bK\b|message-rights k /);
    expect(none.out).toContain('machine admin message-rights allow <topic> <origin> <receiver>');
    await run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    const listed = await run({ kind: 'list' }, { prompt: async () => { throw new Error('no passphrase expected'); } }).done;
    expect(listed.out).not.toMatch(/\bK\b/);
    expect(listed.out).toContain('desktop -> laptop: task');
  });

  it('a stored manifest altered by hand is refused on read, with the fix', async () => {
    await run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    const file = messageRightsFile(a);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.signed.body.serial += 1;
    writeFileSync(file, JSON.stringify(raw));
    expect(() => held()).toThrow(/does not verify/);
  });

  it('a machine without the admin key refuses to sign and says where to run it', async () => {
    const b = join(root, 'b');
    await expect(runMessageRights(b, { action: { kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }, prompt: async () => passphrase, say: () => undefined, now: () => clock })).rejects.toThrow(/no admin key/);
  });
});

describe('machine admin message-rights distribution', () => {
  it('allow and remove each end by sending the NEW signed manifest, and the output says who was told', async () => {
    const k = await run({ kind: 'allow', topic: 'task', origin: 'laptop', receiver: 'desktop' }).done;
    const allow = await run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    const remove = await run({ kind: 'remove', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    expect(sent).toEqual([k.signed, allow.signed, remove.signed]);
    expect(sent.map((m) => m.body.serial)).toEqual([...sent.map((m) => m.body.serial)].sort((x, y) => x - y));
    expect(allow.out).toContain('laptop');
    expect(allow.out).toContain('delivered');
    expect(allow.out).not.toContain('not built yet');
  });

  it('a machine that is offline is named with the command to run, and the command still succeeds (the manifest stands)', async () => {
    answer = () => report({ offline: [{ toUuid: 'u', toName: 'laptop', kind: 'message-rights', cause: 'no route' }] });
    const r = await run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    expect(r.out).toMatch(/laptop\s+waiting: offline, not told yet/);
    expect(r.out).toContain('Fix: when it is back online, run `machine admin distribute <machine>`');
    expect(held()?.body.rights).toHaveLength(1);
  });

  it('a failed delivery keeps the signed manifest, names the machine and the fix, and fails the command (non-zero)', async () => {
    answer = () => report({ failures: [{ toUuid: 'u', toName: 'laptop', kind: 'message-rights', id: undefined, message: 'the relay refused it' }] });
    await expect(run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done).rejects.toThrow(/laptop\s+failed: the relay refused it[\s\S]*Fix: fix the cause above, then run `machine admin distribute <machine>`/);
    // Never undone: the manifest is signed and stored here.
    expect(held()?.body.rights).toHaveLength(1);
  });

  it('a delivery that throws is reported as a failure line, never swallowed', async () => {
    await expect(run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }, { distribute: async () => { throw new Error('no relay token'); } }).done).rejects.toThrow(/no relay token/);
    expect(held()?.body.rights).toHaveLength(1);
  });

  it('nothing changed, --list and a refused change send nothing', async () => {
    await run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    sent.length = 0;
    await run({ kind: 'allow', topic: 'task', origin: 'desktop', receiver: 'laptop' }).done;
    await run({ kind: 'remove', topic: 'other', origin: 'desktop', receiver: 'laptop' }).done;
    await run({ kind: 'list' }).done;
    await expect(run({ kind: 'allow', topic: 'task', origin: 'ghost', receiver: 'laptop' }).done).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});

describe('machine admin message-rights set --file (MACH-274)', () => {
  const fileOf = (content: unknown): string => {
    const f = join(root, 'manifest.json');
    writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content));
    return f;
  };
  const set = (content: unknown, extra: Partial<MessageRightsOptions> = {}) => run({ kind: 'set', file: fileOf(content) }, extra);
  const right = (from: string, to: string, topic: string) => ({ from, to, topic });

  it('replaces the rights in ONE signature and ONE distribution, printing the diff before signing', async () => {
    const r = set({ rights: [right('desktop', 'laptop', 'task'), right('laptop', 'desktop', 'task'), right('desktop', 'laptop', 'flow-request')] });
    const result = await r.done;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(result.signed);
    const body = held()?.body;
    expect(body).not.toHaveProperty('k');
    const self = adminMachineIdentity(a)?.uuid ?? '';
    const laptop = body?.rights.find((e) => e.origin === self)?.receiver ?? '';
    expect(rightFor(body, self, 'task', laptop)).toEqual({ ok: true });
    expect(rightFor(body, self, 'flow-request', laptop)).toEqual({ ok: true });
    expect(rightFor(body, laptop, 'task', self)).toEqual({ ok: true });
    const said = r.said.join('');
    expect(said).toContain('+ desktop -> laptop: task');
    expect(said).not.toMatch(/\bK\b/);
    expect(said.indexOf('+ desktop -> laptop: task')).toBeLessThan(said.indexOf('Signing...'));
    expect(result.out).toContain('3 rights');
  });

  it('is the COMPLETE target: rights absent from the file are removed, shown as -, serial rises once', async () => {
    await set({ rights: [right('desktop', 'laptop', 'task'), right('laptop', 'desktop', 'task')] }).done;
    const serial = held()?.body.serial ?? 0;
    const r = set({ rights: [right('desktop', 'laptop', 'task')] });
    await r.done;
    expect(r.said.join('')).toContain('- laptop -> desktop: task');
    expect(held()?.body.rights).toHaveLength(1);
    expect(held()?.body.serial).toBeGreaterThan(serial);
    expect(sent).toHaveLength(2);
  });

  it('an empty rights list undoes everything', async () => {
    await set({ rights: [right('desktop', 'laptop', 'task')] }).done;
    await set({ rights: [] }).done;
    expect(held()?.body.rights).toEqual([]);
  });

  it('the same manifest again signs and sends nothing', async () => {
    await set({ rights: [right('desktop', 'laptop', 'task')] }).done;
    sent.length = 0;
    const again = await set({ rights: [right('laptop', 'desktop', 'x'), right('desktop', 'laptop', 'task')].slice(1) }).done;
    expect(again.out).toContain('nothing changed');
    expect(sent).toEqual([]);
  });

  it.each([
    ['unknown machine', { rights: [right('ghost', 'laptop', 'task')] }, /ghost/],
    ['unknown topic', { rights: [right('desktop', 'laptop', 'Task!')] }, /topic.*Fix/s],
    ['duplicate right', { rights: [right('desktop', 'laptop', 'task'), right('desktop', 'laptop', 'task')] }, /duplicate.*Fix/is],
    ['k present (any value)', { k: 2, rights: [] }, /no K.*Fix: remove "k"/s],
    ['rights missing', {}, /"rights".*Fix/s],
    ['entry without topic', { rights: [{ from: 'desktop', to: 'laptop' }] }, /rights\[0\].*topic.*Fix/s],
    ['unknown key', { rights: [], extra: 1 }, /extra.*Fix/s],
    ['not JSON', '{nope', /not valid JSON.*Fix/s],
  ])('%s: refused with cause and fix, nothing signed, no passphrase asked', async (_name, content, expected) => {
    await expect(set(content, { prompt: async () => { throw new Error('passphrase must not be asked'); } }).done).rejects.toThrow(expected);
    expect(existsSync(messageRightsFile(a))).toBe(false);
    expect(sent).toEqual([]);
  });

  it('a missing file is refused with the path', async () => {
    await expect(run({ kind: 'set', file: join(root, 'absent.json') }).done).rejects.toThrow(/absent\.json.*Fix/s);
  });

  it('reports a failed delivery like the other verbs (signed state kept, command fails)', async () => {
    answer = () => report({ failures: [{ toUuid: 'u', toName: 'laptop', kind: 'message-rights', id: undefined, message: 'the relay refused it' }] });
    await expect(set({ rights: [right('desktop', 'laptop', 'task')] }).done).rejects.toThrow(/laptop\s+failed: the relay refused it/);
    expect(held()?.body.rights).toHaveLength(1);
  });

  it('the command line: set --file works, and set without --file is a usage error with the example', async () => {
    const prompt = async () => passphrase;
    const ok = await cli(a, ['admin', 'message-rights', 'set', '--file', fileOf({ rights: [] })], prompt);
    expect(ok.code, ok.err).toBe(0);
    const bad = await cli(a, ['admin', 'message-rights', 'set'], prompt);
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain('machine admin message-rights set --file');
  });
});

describe('machine admin message-rights (the command line)', () => {
  it('allow, then --list: exit 0 and the stored state; a bad word is a usage error with the example', async () => {
    const prompt = async () => passphrase;
    const allow = await cli(a, ['admin', 'message-rights', 'allow', 'task', 'desktop', 'laptop'], prompt);
    expect(allow.code, allow.err).toBe(0);
    const list = await cli(a, ['admin', 'message-rights', '--list']);
    expect(list.code, list.err).toBe(0);
    expect(list.out).toContain('desktop -> laptop: task');
    const bad = await cli(a, ['admin', 'message-rights', 'allow', 'task'], prompt);
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain('machine admin message-rights --list');
  });
});
