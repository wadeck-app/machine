import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import type { CliLog } from './cliLog.js';
import { readMachine } from './identity.js';
import { cli, fakeTiming, ok, openDocumentFor, storeNetworkAlias, acknowledgePending, acknowledgeSignedPolicies } from './testing.js';

// `machine admin allow` (decision 54): one command instead of a hand-written draft, `admin sign-policy --out` and `policy install`.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const MACHINE_CODE = '12345678';
const SECOND_CODE = '22223333';
const ADMIN_CODE = '87654321';
const yes = async () => 'y';
const forbidden = (what: string) => async (): Promise<string> => {
  throw new Error(`${what} must not be asked`);
};

let root: string;
let a: string;
let b: string;
let relay: FakeRelay;
let passphrase: string;

type PolicyDoc = { body: { kind: string; payload: { body: { version: number; baseVersion: number; target: string; defaults: { shell: string; command: string }[]; peers: Record<string, unknown> } } } };
// The documents are sealed to the machine in `b` (decision 78): opened here with its key, so the assertions read the clear payload as before.
const policyDocs = (uuid: string): PolicyDoc[] =>
  relay
    .inbox(uuid)
    .map((d) => d.document as unknown as { body: PolicyDoc['body'] })
    .filter((d) => d.body.kind === 'policy')
    .map((d) => ({ body: { ...d.body, payload: openDocumentFor(b, d) as PolicyDoc['body']['payload'] } }));
/** The command log of a run, as a fake: what `out.detail` receives (the facts the screen no longer prints). */
const logged = (): { details: string[]; log: CliLog } => {
  const details: string[] = [];
  return { details, log: { output: () => undefined, detail: (t) => void details.push(t), path: join(root, 'logs', 'fake.ndjson'), finish: () => undefined } };
};
const allow = (args: string[], ask: (l: string) => Promise<string> = yes, pass: (l: string) => Promise<string> = async () => passphrase) => cli(a, ['admin', 'allow', ...args], pass, { ask });

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-allow-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  relay = await startFakeRelay({ code: MACHINE_CODE, moreCodes: [SECOND_CODE], adminCode: ADMIN_CODE });
});
afterEach(async () => {
  acknowledgeSignedPolicies(false);
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

/** The admin machine "desktop" and a second machine "laptop", both enrolled through the fake relay. */
async function twoMachines(): Promise<void> {
  await ok(a, ['init', '--name', 'desktop']);
  const init = await ok(a, ['admin', 'init', '--generate']);
  passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
  await ok(a, ['admin', 'login', ADMIN_CODE, '--full-access', '--relay', relay.url]);
  const first = await cli(a, ['join', MACHINE_CODE, '--relay', relay.url], async () => passphrase, { timing: fakeTiming(), ask: forbidden('a question') });
  expect(first.code, first.err).toBe(0);
  await ok(b, ['init', '--name', 'laptop']);
  await ok(b, ['join', SECOND_CODE, '--relay', relay.url, '--no-wait']);
  const approved = await cli(a, ['admin', 'approve', '--relay', relay.url], async () => passphrase, { ask: yes });
  expect(approved.code, approved.err).toBe(0);
  const joined = await cli(b, ['join', '--resume'], undefined, { timing: fakeTiming(), ask: yes });
  expect(joined.code, joined.err).toBe(0);
}

/** What the daemon of `laptop` does with a policy of its inbox: the signed document is installed with `policy install`. */
async function installOnLaptop(doc: PolicyDoc, name: string): Promise<{ code: number; err: string }> {
  const file = join(root, name);
  writeFileSync(file, JSON.stringify(doc.body.payload));
  return cli(b, ['policy', 'install', file]);
}

describe('machine admin allow <machine> <command>', () => {
  it('builds version 1 from nothing, shows what is added, asks y/N then the passphrase, signs, sends it through the relay inbox, and says what happens next', async () => {
    await twoMachines();
    const asked: string[] = [];
    const prompts: string[] = [];
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'hello'], async (l) => (prompts.push(l), passphrase), { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toMatch(/Policy for/);
    expect(r.out).toMatch(/Signing\.\.\./);
    expect(r.out).toContain(`+ ${SHELL}  "echo hello"`);
    // The target cannot be reached (no daemon here): the explicit choice comes first, then the question of the policy.
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatch(/Sign on the last verified copy without reading laptop/);
    expect(asked[1]).toMatch(/laptop.*sign policy version 1/);
    expect(prompts).toHaveLength(1);
    const docs = policyDocs(readMachine(b).uuid);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.body.payload.body).toMatchObject({ version: 1, baseVersion: 0, target: readMachine(b).uuid, defaults: [{ shell: SHELL, command: 'echo hello' }] });
    expect(r.out).toMatch(/machine run laptop/);
    // One delivery line for the machine, no relay vocabulary.
    expect(r.out).toMatch(/^ {2}laptop {3}\S/m);
    // The target accepts it as it is: signature, target, base version.
    expect((await installOnLaptop(docs[0] as PolicyDoc, 'v1.json')).code).toBe(0);
    expect(JSON.parse((await ok(b, ['status', '--json'])).out)).toMatchObject({ policyVersion: 1 });
  });

  describe('the last line says the EXACT `machine run` that matches the entry (decision 71)', () => {
    const OTHER = SHELL === 'cmd' ? 'sh' : 'cmd';
    const thenLine = (out: string): string => /Then: (machine run .*)\n/.exec(out)?.[1] ?? '';

    it('the shell of the entry is the one run picks here: no --shell, no suggestion', async () => {
      await twoMachines();
      const r = await allow(['laptop', '--shell', SHELL, '--', 'echo hello']);
      expect(r.code, r.err).toBe(0);
      expect(thenLine(r.out)).toBe('machine run laptop -- "echo hello"');
      expect(r.out).not.toContain('make ');
    });

    it('no --shell given and no default shell for that machine: refused with the fix, nothing is signed', async () => {
      await twoMachines();
      const r = await cli(a, ['admin', 'allow', 'laptop', '--', 'ls'], forbidden('a passphrase'), { ask: forbidden('a question') });
      expect(r.code).toBe(2);
      expect(r.err).toContain('[fail] the platform of "laptop" is not known on this machine, so its shell is not guessed (a command signed with the wrong shell is refused as not-listed, or cannot run there)\nFix: machine admin allow laptop --shell <cmd|ps|sh|bash> -- <command> (cmd or ps on Windows, sh or bash on Linux or macOS), or once for every command: machine peer connect laptop --shell <shell>\n');
      expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
    });

    it('another shell than the one run picks (a Windows admin, a Linux target): --shell in the command, and how to make it the default', async () => {
      await twoMachines();
      const r = await allow(['laptop', '--shell', OTHER, '--', 'ls']);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain(`Then: machine run laptop --shell ${OTHER} -- ls (or make ${OTHER} the default for that machine: machine peer connect laptop --shell ${OTHER})`);
    });

    it('the default shell of that machine (peer connect --shell) is what run picks: no --shell, and no suggestion to set it again', async () => {
      await twoMachines();
      expect((await cli(a, ['peer', 'connect', 'laptop', '--shell', OTHER])).code).toBe(0);
      const r = await allow(['laptop', '--shell', OTHER, '--', 'ls']);
      expect(thenLine(r.out)).toBe('machine run laptop -- ls');
      expect(r.out).not.toContain('make ');
      // And the platform shell is now the one that needs --shell.
      const back = await allow(['laptop', '--shell', SHELL, '--', 'pwd']);
      expect(back.out).toContain(`Then: machine run laptop --shell ${SHELL} -- pwd`);
    });

    it('a damaged connections.json: the hint keeps --shell (always right) and says why', async () => {
      await twoMachines();
      writeFileSync(join(a, 'connections.json'), '{ nope');
      const r = await allow(['laptop', '--shell', SHELL, '--', 'ls']);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain(`Then: machine run laptop --shell ${SHELL} -- ls`);
      expect(r.out).toMatch(/\[warn\].*connections\.json cannot be used/);
    });

    it('a remove says nothing to run', async () => {
      await twoMachines();
      await allow(['laptop', '--shell', SHELL, '--', 'ls']);
      const r = await allow(['laptop', '--remove', '--shell', SHELL, '--', 'ls']);
      expect(r.out).not.toContain('Then: machine run');
    });
  });

  it('the next allow builds version 2 from the first (entries kept), a remove builds version 3, and --list shows what is allowed', async () => {
    await twoMachines();
    expect((await allow(['laptop', '--shell', SHELL, '--', 'echo', 'one'])).code).toBe(0);
    const second = await allow(['laptop', '--shell', SHELL, '--', 'echo', 'two']);
    expect(second.code, second.err).toBe(0);
    expect(second.out).toContain(`+ ${SHELL}  "echo two"`);
    const listed = await cli(a, ['admin', 'allow', 'laptop', '--list']);
    expect(listed.code, listed.err).toBe(0);
    expect(listed.out).toContain(`${SHELL}  "echo one"`);
    expect(listed.out).toContain(`${SHELL}  "echo two"`);
    expect(listed.out).toMatch(/version 2/);

    const removed = await allow(['laptop', '--remove', '--shell', SHELL, '--', 'echo', 'one']);
    expect(removed.code, removed.err).toBe(0);
    expect(removed.out).toContain(`- ${SHELL}  "echo one"`);
    const docs = policyDocs(readMachine(b).uuid);
    expect(docs.map((d) => d.body.payload.body.version)).toEqual([1, 2, 3]);
    expect(docs[2]?.body.payload.body.defaults).toEqual([{ shell: SHELL, command: 'echo two' }]);
    // The target applies them in order, each edited from the previous one.
    for (const [i, doc] of docs.entries()) expect((await installOnLaptop(doc, `v${i + 1}.json`)).code).toBe(0);
  });

  it('allowing what is already allowed, or removing what is not, signs nothing (the base is read first: the choice and the passphrase are spent, no document is signed)', async () => {
    await twoMachines();
    await allow(['laptop', '--shell', SHELL, '--', 'echo', 'one']);
    const again = await allow(['laptop', '--shell', SHELL, '--', 'echo', 'one']);
    expect(again.code, again.err).toBe(0);
    expect(again.out).toMatch(/already allowed/);
    const missing = await allow(['laptop', '--remove', '--shell', SHELL, '--', 'echo', 'nope']);
    expect(missing.code, missing.err).toBe(0);
    expect(missing.err).toMatch(/not allowed.*nothing to remove/);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(1);
  });

  it('says which shell it chose from the default of that machine, and why; with --shell it says nothing about it', async () => {
    await twoMachines();
    expect((await cli(a, ['peer', 'connect', 'laptop', '--shell', SHELL])).code).toBe(0);
    const implicit = await allow(['laptop', '--', 'echo', 'x']);
    expect(implicit.code, implicit.err).toBe(0);
    expect(implicit.out).toContain(`+ ${SHELL}  "echo x"`);
    expect(implicit.out).toContain(`shell "${SHELL}": the default of "laptop" on this machine (machine peer connect laptop --shell); --shell overrides it\n`);
    const explicit = await allow(['laptop', '--shell', SHELL, '--', 'echo', 'y']);
    expect(explicit.err + explicit.out).not.toMatch(/the default of "laptop"/);
  });

  it('an explicit shell that contradicts the default shell of that machine is warned about, the entry is still signed with it', async () => {
    await twoMachines();
    const other = SHELL === 'cmd' ? 'sh' : 'cmd';
    expect((await cli(a, ['peer', 'connect', 'laptop', '--shell', SHELL])).code).toBe(0);
    const r = await allow(['laptop', '--shell', other, '--', 'echo', 'z']);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toMatch(/\[warn\] shell "\w+" is a .* shell but the default shell of "laptop" on this machine is "\w+".*Fix: machine peer connect laptop --shell \w+, if the default is the wrong one/s);
  });

  it('says before the passphrase that this machine holds no copy of the policy: built on version 0, never refused for it', async () => {
    await twoMachines();
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'x'], async () => passphrase, { ask: yes });
    expect(r.out).toContain("This machine holds no verified copy of laptop's policy: building on version 0 (empty). If laptop already has a policy it will refuse this change and tell its version.");
    expect(r.out.indexOf('building on version 0')).toBeLessThan(r.out.indexOf('Signing...'));
  });

  it('the human can decline: nothing is signed, nothing is sent, the passphrase is not asked', async () => {
    await twoMachines();
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'x'], forbidden('a passphrase'), { ask: async () => 'n' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not confirmed.*Nothing was signed/);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
    expect(existsSync(join(a, 'policies'))).toBe(false);
  });

  it('a wrong passphrase signs nothing and records nothing', async () => {
    await twoMachines();
    const r = await allow(['laptop', '--shell', SHELL, '--', 'echo', 'x'], yes, async () => 'definitely not the passphrase');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/wrong passphrase/);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
    expect(existsSync(join(a, 'policies'))).toBe(false);
  });

  it('an unknown machine is a reference error (exit 3) before anything is asked', async () => {
    await twoMachines();
    const r = await cli(a, ['admin', 'allow', 'nothere', '--shell', SHELL, '--', 'echo', 'x'], forbidden('a passphrase'), { ask: forbidden('a question') });
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/unknown machine "nothere"/);
  });

  it('a friendly alias is accepted as the machine reference', async () => {
    await twoMachines();
    await storeNetworkAlias(a, passphrase, 'portable', readMachine(b).uuid);
    const r = await allow(['PORTABLE', '--shell', SHELL, '--', 'echo', 'x']);
    expect(r.code, r.err).toBe(0);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(1);
  });

  it('without the admin relay token it signs as ever (question and passphrase), names the offline target with the exact retry and exits 0; --out also writes a file that installs by hand', async () => {
    await twoMachines();
    rmSync(join(a, '_secrets_', 'relay-admin.json'));
    const out = join(root, 'signed.json');
    const written = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--out', out, '--', 'echo', 'x'], async () => passphrase, { ask: yes });
    expect(written.code, written.err).toBe(0);
    expect(written.out).toMatch(/not told yet: laptop/);
    expect(written.err).not.toMatch(/machine admin login <code> --relay/);
    expect(written.out + written.err).toContain(`machine admin distribute --policy ${out}`);
    expect((await cli(b, ['policy', 'install', out])).code).toBe(0);
  });

  it('on the admin machine itself the policy is installed here, no relay involved', async () => {
    await twoMachines();
    const r = await allow(['desktop', '--shell', SHELL, '--', 'echo', 'mine']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/\[ok\] in force on this machine/);
    expect(JSON.parse((await ok(a, ['status', '--json'])).out)).toMatchObject({ policyVersion: 1 });
    expect(policyDocs(readMachine(a).uuid)).toHaveLength(0);
    const next = await allow(['desktop', '--shell', SHELL, '--', 'echo', 'again']);
    expect(next.out).toContain(`+ ${SHELL}  "echo again"`);
  });

  it('a peer with its own list is named: the change does not apply to it', async () => {
    await twoMachines();
    const target = readMachine(b).uuid;
    const draft = join(root, 'draft.json');
    writeFileSync(draft, JSON.stringify({ v: 1, target, version: 1, baseVersion: 0, defaults: [], peers: { [readMachine(a).uuid]: [{ shell: SHELL, command: 'echo own' }] } }));
    expect((await cli(a, ['admin', 'sign-policy', draft, '--out', join(root, 's.json')], async () => passphrase)).code).toBe(0);
    // The target acknowledged it (the cache): the next allow is edited from it.
    acknowledgePending(a);
    const r = await allow(['laptop', '--shell', SHELL, '--', 'echo', 'x']);
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).toMatch(/\[warn\].*own list.*desktop/);
    expect(readFileSync(join(a, 'policies', `${target}.json`), 'utf8')).toContain('"version": 2');
  });

  it('usage: a command is needed (except --list), words with spaces must be quoted as one argument, --list and --remove are exclusive', async () => {
    await twoMachines();
    const none = await cli(a, ['admin', 'allow', 'laptop']);
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/^\[fail\] `machine admin allow` needs a command\.\nFix: machine admin allow laptop -- <command>\n/);
    const spaced = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'a b']);
    expect(spaced.code).toBe(2);
    expect(spaced.err).toMatch(/ONE quoted argument/);
    const both = await cli(a, ['admin', 'allow', 'laptop', '--list', '--remove', '--', 'x']);
    expect(both.code).toBe(2);
    const badShell = await cli(a, ['admin', 'allow', 'laptop', '--shell', 'zsh', '--', 'x']);
    expect(badShell.code).toBe(2);
    expect(badShell.err).toMatch(/unknown shell "zsh"/);
    const stray = await cli(a, ['status', '--list']);
    expect(stray.code).toBe(2);
    expect(stray.err).toMatch(/--list does not apply to `machine status`.*Fix: machine admin allow <machine> --list/s);
  });
});
