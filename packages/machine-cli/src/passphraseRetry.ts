import { unlockAdminKey, withPassphraseRetry, type Prompt } from './admin.js';

// One passphrase loop for every admin command that signs: a wrong passphrase is asked again (PASSPHRASE_ATTEMPTS in all, the same hint at each prompt) instead of
// ending the command at the first typo. A damaged or foreign key file is not a typo: it is never retried. The loop itself (`withPassphraseRetry`) lives in admin.ts,
// next to the error it catches, so that `signPolicyFile` can use it without a cycle.

export { withPassphraseRetry };

/** `say` of a command takes text with its line break; the helpers here speak in lines. */
export const asLines = (say: (text: string) => void) => (line: string): void => say(`${line}\n`);

/** `unlockAdminKey` with the loop. `unlock` is injectable for tests. */
export function unlockAdminKeyRetry(configDir: string, prompt: Prompt, sayLine: (line: string) => void, unlock: typeof unlockAdminKey = unlockAdminKey): ReturnType<typeof unlockAdminKey> {
  return withPassphraseRetry(() => unlock(configDir, prompt), sayLine);
}
