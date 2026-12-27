import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminKeyCopyShortCode, type AdminKeyEnvelope, getErrorMessage } from '@wadeck-app/machine-core';
import { adminKeyFile } from './admin.js';
import { runKeyAccept, runKeyReject, type KeyCommandOptions } from './adminKeyCommand.js';
import { addPendingCopy, findPendingCopy, KeyCopyRefusal, readPendingStore } from './adminKeyPending.js';
import { clockText } from './humanTime.js';
import { makeAdmin, ok } from './testing.js';

// MACH-158 and MACH-160: `machine admin key accept|reject` with no id picks the copy (the only one, or a numbered list), and a person types a short code with no
// - or _. Pure: a temp directory, injected prompt/ask/say, no daemon, port, relay or terminal.

let root: string;
let adminDir: string;
let laptop: string;
const NOW = 1_800_000_000;
const SENDER = '33333333-3333-4333-8333-333333333333';
const ID_1 = 'AAAAAAAAAAAAAAAAAAAAAA';
const ID_2 = 'BBBBBBBBBBBBBBBBBBBBBB';
const ID_3 = '_-_-_-_-_-_-_-_-_-_-Q';
const code = (id: string): string => adminKeyCopyShortCode(id);
const at = (secondsAgo: number): string => clockText(NOW - secondsAgo, NOW);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-keypick-'));
  adminDir = join(root, 'desktop');
  laptop = join(root, 'laptop');
  for (const dir of [adminDir, laptop]) {
    mkdirSync(dir);
    await ok(dir, ['init', '--name', dir === adminDir ? 'desktop' : 'laptop']);
  }
  makeAdmin(adminDir);
  await ok(laptop, ['admin', 'pin', join(adminDir, 'admin.json')]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const file = (): AdminKeyEnvelope => JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
const add = (id: string, from: string | null, secondsAgo: number): void => {
  addPendingCopy(laptop, { id, from, adminKeyId: 'k', receivedAt: NOW - secondsAgo, file: file() }, NOW);
};
const ids = (): string[] => readPendingStore(laptop).pending.map((p) => p.id);

/** Scripted visible answers (a missing one means "no terminal") and passphrase answers; records what was said and asked. */
function fake(answers: string[], typed: string[] = ['']) {
  const said: string[] = [];
  const asked: string[] = [];
  const options: KeyCommandOptions = {
    prompt: async () => typed.shift() ?? '',
    ask: async (label) => {
      asked.push(label);
      const next = answers.shift();
      if (next === undefined) {
        throw new Error('no terminal');
      }
      return next;
    },
    say: (text) => said.push(text),
    now: () => NOW,
    audit: async () => undefined,
  };
  return { options, said, asked, text: () => said.join('') };
}

async function refusal(run: Promise<unknown>): Promise<{ cause: string; fix: string }> {
  try {
    await run;
  } catch (e) {
    if (e instanceof KeyCopyRefusal) {
      return { cause: getErrorMessage(e), fix: e.fix };
    }
    throw e;
  }
  throw new Error('expected a KeyCopyRefusal, the command went through');
}

describe('accept with no id', () => {
  it('none waiting: says so and what the sender must run (the name of this machine)', async () => {
    const f = fake([]);
    expect(await refusal(runKeyAccept(laptop, undefined, f.options))).toEqual({
      cause: 'no admin key copy is waiting on this machine',
      fix: 'ask the sender to run `machine admin share-key --to laptop` on the machine that holds the admin key',
    });
  });

  it('one waiting: shows the sender and the local time, asks y/N once, stores it', async () => {
    add(ID_1, SENDER, 300);
    const f = fake(['y']);
    await runKeyAccept(laptop, undefined, f.options);
    expect(f.asked).toEqual(['Store this copy on this machine? [y/N] ']);
    expect(f.text()).toContain(`  code        ${code(ID_1)}\n`);
    expect(f.text()).toContain(`  from        ${SENDER} (not a machine this machine trusts: the document only claims it)\n`);
    expect(f.text()).toContain(`  received    5 min ago (${at(300)})\n`);
    expect(f.text()).not.toContain(ID_1);
    expect(ids()).toEqual([]);
  });

  it('one waiting, no terminal: [fail] cause + the explicit command, the copy stays', async () => {
    add(ID_1, SENDER, 300);
    expect(await refusal(runKeyAccept(laptop, undefined, fake([]).options))).toEqual({
      cause: `no terminal to confirm. Nothing was stored; the copy ${code(ID_1)} is still waiting`,
      fix: `run \`machine admin key accept ${code(ID_1)}\` in a terminal window`,
    });
    expect(ids()).toEqual([ID_1]);
  });

  it('several waiting: a numbered list, the number, then the confirmation; the others stay', async () => {
    add(ID_1, SENDER, 7200);
    add(ID_2, null, 300);
    add(ID_3, SENDER, 60);
    const f = fake(['2', 'y']);
    await runKeyAccept(laptop, undefined, f.options);
    expect(f.said[0]).toBe(
      [
        '3 admin key copies are waiting on this machine:',
        `  1  from ${SENDER} (not a machine this machine trusts), received 2 h ago (${at(7200)}), code ${code(ID_1)}`,
        `  2  from a machine without an identity, received 5 min ago (${at(300)}), code ${code(ID_2)}`,
        `  3  from ${SENDER} (not a machine this machine trusts), received 60 s ago (${at(60)}), code ${code(ID_3)}`,
        '',
      ].join('\n'),
    );
    expect(f.asked).toEqual(['Which copy do you want to accept? Type its number (1-3), Enter to cancel: ', 'Store this copy on this machine? [y/N] ']);
    expect(f.text()).toContain(`  code        ${code(ID_2)}\n`);
    expect(ids()).toEqual([ID_1, ID_3]);
  });

  it('several waiting, the confirmation is n: nothing is stored or removed', async () => {
    add(ID_1, SENDER, 300);
    add(ID_2, SENDER, 200);
    expect(await refusal(runKeyAccept(laptop, undefined, fake(['1', 'n']).options))).toEqual({
      cause: `not accepted: nothing was stored. The copy ${code(ID_1)} is still waiting`,
      fix: `machine admin key accept ${code(ID_1)} stores it, machine admin key reject ${code(ID_1)} removes it`,
    });
    expect(ids()).toEqual([ID_1, ID_2]);
  });

  it.each([
    ['x', '"x" is not a number from 1 to 2: nothing was changed'],
    ['0', '"0" is not a number from 1 to 2: nothing was changed'],
    ['3', '"3" is not a number from 1 to 2: nothing was changed'],
  ])('several waiting, the answer %j is refused with the fix', async (answer, cause) => {
    add(ID_1, SENDER, 300);
    add(ID_2, SENDER, 200);
    expect(await refusal(runKeyAccept(laptop, undefined, fake([answer]).options))).toEqual({
      cause,
      fix: 'run `machine admin key accept` again and type one of 1 to 2, or name the copy with its code: machine admin key accept <code>',
    });
    expect(ids()).toHaveLength(2);
  });

  it('several waiting, Enter cancels without touching anything', async () => {
    add(ID_1, SENDER, 300);
    add(ID_2, SENDER, 200);
    expect(await refusal(runKeyAccept(laptop, undefined, fake(['']).options))).toEqual({
      cause: 'no copy chosen: nothing was changed; 2 copies are still waiting',
      fix: 'run `machine admin key accept` again and type a number from 1 to 2',
    });
  });

  it('several waiting, no terminal: the list is printed and the fix names the codes command', async () => {
    add(ID_1, SENDER, 300);
    add(ID_2, SENDER, 200);
    const f = fake([]);
    expect(await refusal(runKeyAccept(laptop, undefined, f.options))).toEqual({
      cause: 'no terminal to pick a copy. Nothing was changed; 2 copies are still waiting',
      fix: 'run `machine admin key accept <code>` with one of the codes above, or run `machine admin key accept` in a terminal window',
    });
    expect(f.said[0]).toContain(`code ${code(ID_2)}`);
  });
});

describe('a copy named by a person', () => {
  it('the short code has no - or _, whatever the id holds', () => {
    for (const id of [ID_1, ID_2, ID_3]) expect(code(id)).toMatch(/^[a-z2-7]{10}$/);
  });

  it('accept takes the full id, a prefix of the id, a prefix of the short code, in any case', async () => {
    add(ID_1, SENDER, 300);
    add(ID_3, SENDER, 200);
    for (const reference of [ID_3, ID_3.slice(0, 6), code(ID_3), code(ID_3).slice(0, 5), code(ID_3).toUpperCase()]) {
      expect(findPendingCopy(laptop, reference).id).toBe(ID_3);
    }
  });

  it('two copies that share the start of their code: loud, naming every code, nothing removed', async () => {
    // Same first 16 bytes but the last one: the first 10 base32 characters are equal.
    add('AAAAAAAAAAAAAAAAAAAAAA', SENDER, 300);
    add('AAAAAAAAAAAAAAAAAAAAAg', SENDER, 200);
    expect(await refusal(runKeyAccept(laptop, 'aaaa', fake([]).options))).toEqual({
      cause: '"aaaa" matches 2 waiting copies (codes: aaaaaaaaaa, aaaaaaaaaa)',
      fix: 'machine admin key accept <code> with more characters, up to the whole code (aaaaaaaaaa, aaaaaaaaaa)',
    });
    expect(ids()).toHaveLength(2);
  });

  it('an unknown or too short reference names the codes that wait', async () => {
    add(ID_1, SENDER, 300);
    expect(await refusal(runKeyAccept(laptop, 'zzzzzzzz', fake([]).options))).toEqual({
      cause: `no waiting copy matches "zzzzzzzz" (waiting: ${code(ID_1)})`,
      fix: 'give a code of at least 4 characters, or run `machine admin key accept` with no code to pick from the list',
    });
    expect((await refusal(runKeyReject(laptop, 'aa', fake([]).options))).fix).toContain('`machine admin key reject`');
  });

  it('accept <code> keeps working without any picker question', async () => {
    add(ID_1, SENDER, 300);
    add(ID_2, SENDER, 200);
    const f = fake(['y']);
    await runKeyAccept(laptop, code(ID_2), f.options);
    expect(f.asked).toEqual(['Store this copy on this machine? [y/N] ']);
    expect(ids()).toEqual([ID_1]);
  });
});

describe('reject with no id', () => {
  it('none waiting: the same cause and fix as accept', async () => {
    expect((await refusal(runKeyReject(laptop, undefined, fake([]).options))).cause).toBe('no admin key copy is waiting on this machine');
  });

  it('one waiting: says who and when, asks y/N, removes it on y', async () => {
    add(ID_1, null, 300);
    const f = fake(['y']);
    await runKeyReject(laptop, undefined, f.options);
    expect(f.said[0]).toBe(`One admin key copy is waiting: from a machine without an identity, received 5 min ago (${at(300)}), code ${code(ID_1)}.\n`);
    expect(f.asked).toEqual(['Reject the copy from a machine without an identity? [y/N] ']);
    expect(f.said[1]).toBe(`[ok] the waiting copy ${code(ID_1)} was rejected and removed; the key file of this machine was not touched. The sender can send it again (it asks for nothing here until you accept)\n`);
    expect(ids()).toEqual([]);
  });

  it('one waiting, n: nothing removed; no terminal: the explicit command', async () => {
    add(ID_1, null, 300);
    expect(await refusal(runKeyReject(laptop, undefined, fake(['n']).options))).toEqual({
      cause: `not rejected: nothing was removed. The copy ${code(ID_1)} is still waiting`,
      fix: `machine admin key reject ${code(ID_1)} removes it, machine admin key accept ${code(ID_1)} stores it`,
    });
    expect(await refusal(runKeyReject(laptop, undefined, fake([]).options))).toEqual({
      cause: `no terminal to confirm. Nothing was removed; the copy ${code(ID_1)} is still waiting`,
      fix: `run \`machine admin key reject ${code(ID_1)}\` (naming the copy needs no question)`,
    });
    expect(ids()).toEqual([ID_1]);
  });

  it('several waiting: the number, then the confirmation naming the code', async () => {
    add(ID_1, null, 300);
    add(ID_2, null, 200);
    const f = fake(['2', 'yes']);
    await runKeyReject(laptop, undefined, f.options);
    expect(f.asked).toEqual(['Which copy do you want to reject? Type its number (1-2), Enter to cancel: ', `Reject the copy ${code(ID_2)} from a machine without an identity? [y/N] `]);
    expect(ids()).toEqual([ID_1]);
  });

  it('reject <code> removes it at once, with no question', async () => {
    add(ID_1, null, 300);
    const f = fake([]);
    await runKeyReject(laptop, code(ID_1).slice(0, 6), f.options);
    expect(f.asked).toEqual([]);
    expect(ids()).toEqual([]);
  });
});
