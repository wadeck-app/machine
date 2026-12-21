import { PromptTimeoutError } from './prompt.js';
import { blankBefore } from './steps.js';

// The "Allow list" step of `machine join` and `machine setup` (decision 70): who manages what the peers may run on THIS machine.
// The choice is local to this machine: mode admin (said "the network" to the person) is the default (nothing to set up), mode local needs no admin signature (decision 68).

export type AllowListMode = 'admin' | 'local';
export type AllowListHow = 'flag' | 'answer' | 'default-no-terminal' | 'default-unclear';

/** The question: one line, the choices on it, a blank line after (the prompt follows). No "admin": any machine may be the admin; the choice is the network (default, mode admin) or this machine (mode local). */
export const allowListQuestion = (): string => '  The allow list is managed by:   1 the network (default)   2 this machine\n\n';

/** The label of the prompt. */
export const ALLOW_LIST_PROMPT = '  Choice [1]: ';

/** "1", "network", "admin", "" (Enter) -> admin; "2", "local" -> local; anything else: undefined. */
export function parseAllowListAnswer(answer: string): AllowListMode | undefined {
  const a = answer.trim().toLowerCase();
  if (a === '' || a === '1' || a === 'network' || a === 'admin') return 'admin';
  if (a === '2' || a === 'local') return 'local';
  return undefined;
}

const MAX_ATTEMPTS = 3;

export interface ChooseOptions {
  /** `--policy admin|local`: the question is not asked. */
  flag?: AllowListMode;
  /** A visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  warn: (text: string) => void;
}

/**
 * Chooses the mode. Without a flag and without a terminal the default is `admin` AND it is said (never silent); a
 * question left unanswered in time (PromptTimeoutError) is not turned into an answer, it propagates.
 */
export async function chooseAllowList(o: ChooseOptions): Promise<{ mode: AllowListMode; how: AllowListHow }> {
  if (o.flag !== undefined) {
    o.say(`${blankBefore(o.say)}  Allow list: ${o.flag === 'admin' ? 'managed by the network' : 'managed by this machine'}   (--policy ${o.flag})\n`);
    return { mode: o.flag, how: 'flag' };
  }
  o.say(`${blankBefore(o.say)}${allowListQuestion()}`);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let answer: string;
    try {
      answer = await o.ask(ALLOW_LIST_PROMPT);
    } catch (e) {
      if (e instanceof PromptTimeoutError) throw e;
      o.warn(`\n  [warn] no terminal to ask who manages the allow list: the default applies, the network manages it (nothing to set up here). Pass --policy local to manage it on this machine, or run \`machine policy local enable\` later\n`);
      return { mode: 'admin', how: 'default-no-terminal' };
    }
    const mode = parseAllowListAnswer(answer);
    if (mode !== undefined) return { mode, how: 'answer' };
    if (attempt < MAX_ATTEMPTS) o.warn(`\n  [warn] "${answer.trim().slice(0, 40)}" is not a choice: type 1 (the network), 2 (this machine) or press Enter for 1. Attempt ${attempt} of ${MAX_ATTEMPTS}\n`);
  }
  o.warn('\n  [warn] no valid choice after 3 attempts: the default applies, the network manages the allow list. Run `machine policy local enable` to manage it on this machine\n');
  return { mode: 'admin', how: 'default-unclear' };
}
