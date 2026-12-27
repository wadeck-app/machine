// The one y/N confirmation of the signing commands. Safe direction only: `true` needs an explicit y/yes; an
// empty or unknown answer is asked again (a few times), never read as a yes.

const MAX_EMPTY = 3;
const MAX_SHOWN = 20;
const HINT = 'Type y then Enter to sign, n then Enter to cancel.';
const FIX = 'run the same command again in a terminal window and answer the question that appears with y then Enter';

/** The question was not answered y or n after the re-asks; nothing was signed. */
export class ConfirmRefusedError extends Error {}

const shown = (text: string): string => `"${text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}...` : text}"`;

/** true for y/yes, false for n/no. Errors of `ask` (no terminal, time-out) are not caught. */
export async function confirmYes(ask: (question: string) => Promise<string>, question: string): Promise<boolean> {
  let empty = 0;
  let unknown = 0;
  let current = question;
  for (;;) {
    const raw = await ask(current);
    const answer = raw.trim();
    if (/^(y|yes)$/i.test(answer)) {
      return true;
    }
    if (/^(n|no)$/i.test(answer)) {
      return false;
    }
    if (answer === '') {
      empty += 1;
      if (empty >= MAX_EMPTY) {
        throw new ConfirmRefusedError(`not confirmed: ${MAX_EMPTY} empty answers were received (Enter alone). Nothing was signed or sent: ${FIX}`);
      }
    } else {
      unknown += 1;
      if (unknown >= 2) {
        throw new ConfirmRefusedError(`not confirmed: ${shown(answer)} was received, which is neither y nor n. Nothing was signed or sent: ${FIX}`);
      }
    }
    current = `${HINT}\n${question}`;
  }
}
