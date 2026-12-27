import { describe, expect, it } from 'vitest';
import { WrongPassphraseError } from './admin.js';
import { unlockAdminKeyRetry, withPassphraseRetry } from './passphraseRetry.js';

// The passphrase of an admin command: a wrong one is asked again (3 tries in all), it never ends the command at the first typo.

const wrong = (): WrongPassphraseError => new WrongPassphraseError('admin key file: wrong passphrase or damaged key file (/cfg/admin-key.json)');

describe('withPassphraseRetry', () => {
  it('a right passphrase at once says nothing', async () => {
    const said: string[] = [];
    expect(await withPassphraseRetry(async () => 'key', (t) => said.push(t))).toBe('key');
    expect(said).toEqual([]);
  });

  it('a wrong one is asked again with the tries left, then the work goes on', async () => {
    const said: string[] = [];
    let calls = 0;
    const r = await withPassphraseRetry(
      async () => {
        calls++;
        if (calls < 3) {
          throw wrong();
        }
        return 'key';
      },
      (t) => said.push(t),
    );
    expect(r).toBe('key');
    expect(said).toEqual(['Wrong passphrase, try again (2 left)', 'Wrong passphrase, try again (1 left)']);
  });

  it('three wrong ones in all: the last error is thrown, after exactly two re-prompts', async () => {
    const said: string[] = [];
    let calls = 0;
    await expect(
      withPassphraseRetry(
        async () => {
          calls++;
          throw wrong();
        },
        (t) => said.push(t),
      ),
    ).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(calls).toBe(3);
    expect(said).toHaveLength(2);
  });

  it('a damaged key file or any other error is never retried', async () => {
    let calls = 0;
    await expect(
      withPassphraseRetry(
        async () => {
          calls++;
          throw new Error('the admin key file does not match');
        },
        () => undefined,
      ),
    ).rejects.toThrow(/does not match/);
    expect(calls).toBe(1);
  });

  it('onWrong runs before each re-prompt (a remembered answer is dropped there)', async () => {
    const events: string[] = [];
    let calls = 0;
    await withPassphraseRetry(
      async () => {
        events.push('try');
        if (++calls < 2) {
          throw wrong();
        }
      },
      (t) => events.push(t),
      () => events.push('forget'),
    );
    expect(events).toEqual(['try', 'forget', 'Wrong passphrase, try again (2 left)', 'try']);
  });
});

describe('unlockAdminKeyRetry', () => {
  it('asks the prompt again through the injected unlock and prints one line per mistake', async () => {
    const said: string[] = [];
    const typed = ['bad one', 'bad two', 'good'];
    const answers: string[] = [];
    const key = await unlockAdminKeyRetry(
      '/cfg',
      async () => typed.shift() as string,
      (t) => said.push(t),
      async (_dir, prompt) => {
        const answer = await prompt('Admin passphrase: ');
        answers.push(answer);
        if (answer !== 'good') {
          throw wrong();
        }
        return { privateKeyPkcs8: Buffer.alloc(1), publicKey: 'pk' } as never;
      },
    );
    expect(answers).toEqual(['bad one', 'bad two', 'good']);
    expect(said).toEqual(['Wrong passphrase, try again (2 left)', 'Wrong passphrase, try again (1 left)']);
    expect((key as { publicKey: string }).publicKey).toBe('pk');
  });
});
