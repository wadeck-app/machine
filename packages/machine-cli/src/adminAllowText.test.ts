import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAllow } from './adminAllow.js';
import type { DistributionReport } from './distribute.js';
import { updateConnection } from './connectionsStore.js';
import { readMachine } from './identity.js';
import { provision, targetHoldingCache } from './testing.js';
import { WrongPassphraseError } from './admin.js';

// The words of `machine admin allow`: what was decided, to whom, delivered or not. Fakes only: no relay, no daemon, no terminal (the machines are files in a temp folder).

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');

let root: string;
let a: string;
let b: string;
let passphrase: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-allowtext-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, []);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const delivered = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: 'x', toName: 'laptop', kind: 'policy', outcome: 'installed', ms: 5 }] });
const offline = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, offline: [{ toUuid: 'x', toName: 'laptop', kind: 'policy', cause: 'refused' }] });

function run(extra: Partial<Parameters<typeof runAllow>[1]> = {}, report: DistributionReport = delivered()) {
  const said: string[] = [];
  const warned: string[] = [];
  const details: string[] = [];
  const events: string[] = [];
  const done = runAllow(a, {
    reference: 'laptop',
    mode: 'allow',
    command: 'echo hello',
    shell: SHELL,
    prompt: async () => (events.push('prompt'), passphrase),
    ask: async () => 'y',
    say: (t) => void (events.push('say'), said.push(t)),
    warn: (t) => void warned.push(t),
    detail: (t) => void details.push(t),
    now: () => Math.floor(Date.now() / 1000),
    distribute: async () => (events.push('distribute'), report),
    withSession: targetHoldingCache(a, readMachine(join(root, 'b')).uuid).runner,
    ...extra,
  });
  return { done, said, warned, details, events };
}

describe('machine admin allow: the result', () => {
  it('one machine, delivered: 4 lines at most (the entry, Signing..., the delivery, what to run)', async () => {
    const r = run();
    const result = await r.done;
    const all = lines(r.said.join(''));
    expect(all.length).toBeLessThanOrEqual(4);
    expect(all[0]).toMatch(new RegExp(`^\\+ ${SHELL}  "echo hello"`));
    expect(all.slice(1)).toEqual(['Signing...', '  laptop   delivered', expect.stringMatching(/^Then: machine run laptop .*echo hello/)]);
    expect(result.kind).toBe('signed');
  });

  it('Signing... is said BEFORE the delivery starts (the wait has feedback at once)', async () => {
    const r = run();
    await r.done;
    expect(r.events.indexOf('distribute')).toBeGreaterThan(-1);
    const order = r.said.join('').indexOf('Signing...');
    expect(order).toBeGreaterThan(-1);
    // said (events 'say') come before distribute
    expect(r.events.slice(0, r.events.indexOf('distribute')).filter((e) => e === 'say').length).toBeGreaterThanOrEqual(2);
  });

  it('no relay talk, no uuid, no version arithmetic, no explanation on the normal output', async () => {
    const r = run();
    await r.done;
    const text = r.said.join('') + r.warned.join('');
    expect(text).not.toMatch(/relay|inbox|uuid|version \d+ ->|entries allowed|Enter the admin passphrase/i);
  });

  it('the facts that were cut go to the log (validity, version); the shell chosen from the default of the peer is said on screen', async () => {
    updateConnection(a, readMachine(b).uuid, (c) => ({ type: 'direct', ...(c ?? {}), shell: 'sh' }));
    const r = run({ shell: undefined as never });
    await r.done;
    expect(r.details.join('\n')).toMatch(/version \d+ -> \d+/);
    expect(r.said.join('')).toContain('shell "sh": the default of "laptop" on this machine (machine peer connect laptop --shell); --shell overrides it\n');
  });

  it('no --shell and no known platform for the target: nothing is signed, the cause and the fix are exact', async () => {
    const r = run({ shell: undefined as never });
    await expect(r.done).rejects.toMatchObject({
      name: 'ShellChoiceError',
      cause: 'the platform of "laptop" is not known on this machine, so its shell is not guessed (a command signed with the wrong shell is refused as not-listed, or cannot run there)',
      fix: 'machine admin allow laptop --shell <cmd|ps|sh|bash> -- <command> (cmd or ps on Windows, sh or bash on Linux or macOS), or once for every command: machine peer connect laptop --shell <shell>',
    });
    expect(r.events).not.toContain('prompt');
    expect(r.events).not.toContain('distribute');
  });

  it('offline machine: the row, one warning and one Fix, and no run suggestion', async () => {
    const r = run({}, offline());
    const result = await r.done;
    const text = r.said.join('');
    expect(text).toContain('  laptop   waiting: offline, not told yet\n');
    expect(text).toMatch(/\[warn\] the signed policy stands; not told yet: laptop\nFix: when it is back online, run `machine admin distribute --policy /);
    expect(text).not.toContain('Then:');
    expect(result).toMatchObject({ kind: 'signed', delivery: 'offline', failed: false });
  });
});

describe('machine admin allow: the passphrase', () => {
  it('a wrong passphrase is asked again: the line says how many tries are left, then it signs', async () => {
    const typed = ['not it', 'not it either', passphrase];
    const r = run({ prompt: async () => typed.shift() as string });
    const result = await r.done;
    expect(result.kind).toBe('signed');
    // The passphrase is asked BEFORE the read and the review (one unlock for the read and the signature): the retries come first, then the review, then Signing.
    expect(r.said.join('')).toMatch(/Wrong passphrase, try again \(2 left\)\nWrong passphrase, try again \(1 left\)\n[\s\S]*Signing\.\.\./);
    expect(typed).toEqual([]);
  });

  it('three wrong ones: the error is a WrongPassphraseError and nothing was signed or recorded', async () => {
    const r = run({ prompt: async () => 'never the passphrase' });
    await expect(r.done).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(r.said.join('')).not.toContain('Signing...');
    expect(r.events).not.toContain('distribute');
  });
});
