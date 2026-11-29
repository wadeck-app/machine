import { describe, expect, it } from 'vitest';
import { nextPolicyBody, unallowableCommand } from './policyEdit.js';

// A command text that the Allow of the admin refuses whatever the admin does (decision 123): the target says so at once instead of holding the request.

const ctx = { target: '11111111-1111-4111-8111-111111111111', adminKeyId: 'a'.repeat(32), now: 1_800_000_000 };

describe('unallowableCommand', () => {
  it('a text that Allow accepts is undefined, redirections included (decision 121)', () => {
    for (const command of ['uptime', 'npm ls -g --depth=0 2>&1 | grep -i queue', 'sort < in.txt > out.txt', 'echo a<b', 'echo a > b']) {
      expect(unallowableCommand('sh', command), command).toBeUndefined();
    }
  });

  it('a <name> text is named with its word, its position and the cause', () => {
    const found = unallowableCommand('sh', 'echo hello <name> now');
    expect(found).toMatchObject({ fragment: '<name>', position: 12, word: 3 });
    expect(found?.message).toMatch(/word 3 \(character 12\) "<name>"/);
    expect(found?.message).toMatch(/read as a typed parameter/);
  });

  it('an incomplete <x:y is named too', () => {
    const found = unallowableCommand('bash', 'task run <n:int(1,5)');
    expect(found).toMatchObject({ fragment: '<n:int(1,5)', position: 10, word: 3 });
  });

  it('a complete placeholder is refused as well: Allow cannot write it as an exact entry', () => {
    const found = unallowableCommand('sh', 'task run <n:int(1,5)>');
    expect(found).toMatchObject({ fragment: '<n:int(1,5)>', word: 3 });
  });

  it('the old <...:...> span over several words is located at its first bracket', () => {
    const found = unallowableCommand('cmd', 'echo <a b:c> x');
    expect(found).toMatchObject({ fragment: '<a b:c>', position: 6, word: 2 });
  });

  it('a long fragment is cut in the message, never the whole command', () => {
    const long = `echo <x:${'a'.repeat(300)}`;
    const found = unallowableCommand('sh', long);
    expect(found?.message.length).toBeLessThan(900);
    expect(found?.message).toContain('...');
  });

  it('the message says what to do and nothing false: quoting does not hide it', () => {
    const message = unallowableCommand('sh', 'echo <name>')?.message ?? '';
    expect(message).toMatch(/nothing was held/i);
    expect(message).toMatch(/quoting does not hide it/);
    expect(message).toMatch(/script file/);
    expect(message).toMatch(/typed entry/);
  });

  it('the text rules of Allow (empty, length, non printable) are covered with its own words', () => {
    expect(unallowableCommand('sh', '')?.message).toMatch(/command must not be empty/);
    expect(unallowableCommand('sh', 'a'.repeat(2049))?.message).toMatch(/longer than 2048/);
    expect(unallowableCommand('sh', 'echo \u00e9')?.message).toMatch(/printable ASCII/);
  });

  it('agrees with the Allow itself: every text it flags is refused by nextPolicyBody, every text it passes is accepted', () => {
    const texts = ['uptime', 'echo <name>', 'task run <n:int(1,5)', 'task run <n:int(1,5)>', 'a 2>&1', 'echo <a b:c> x', 'x <:y', 'dir <C:\\a >out'];
    for (const command of texts) {
      let refused = false;
      try {
        nextPolicyBody(undefined, ctx, { kind: 'allow', entry: { shell: 'sh', command } });
      } catch {
        refused = true;
      }
      expect(unallowableCommand('sh', command) !== undefined, command).toBe(refused);
    }
  });
});
