// Step headers of the multi-step commands (decision 67, shortened 2026-12-22 after the user found them heavy): one helper, one style: a blank line (none above the
// first header), then ONE line `  Step n/N   Title`. No separator line.
//
// Numbering rule: the plan lists the steps of the path the command takes; N is the number of steps that RUN. A step that is already done (identity exists, token saved) or that does not
// exist on this path (no security code to compare when this machine approves itself, no wait with --no-wait) is marked `skipped`: it prints nothing and is not counted (a line "already done"
// tells the person nothing). A path of fewer than MIN_NUMBERED_STEPS steps prints no header at all: with two or three steps the headers are longer than what they announce.
//
// The headers go through the `say` the caller already uses for the prose of the command (stdout, or stderr with --json), so they never
// end in the JSON document. They match no status-line pattern ("[ok]", "[warn]"...), so the command log ignores them.

/** An output that remembers how its text ended, so that a header adds exactly the blank line that is missing (never two). */
export type TrackedSay = ((text: string) => void) & { tail: () => string };

/** Wraps `say`: everything said through the result (the prose of the command AND the headers) is tracked. */
export function trackedSay(say: (text: string) => void): TrackedSay {
  let tail = '';
  const tracked = ((text: string): void => {
    if (text.length === 0) {
      return;
    }
    tail = (tail + text).slice(-2);
    say(text);
  }) as TrackedSay;
  tracked.tail = () => tail;
  return tracked;
}

/** Below this number of steps that run, no header is printed. */
export const MIN_NUMBERED_STEPS = 4;

export interface StepDef {
  /** Identifier used by `begin`; unique in the plan. */
  key: string;
  title: string;
  /** Already done, or not on this path: nothing is printed and it is not counted. The text (why) is for the reader of the code only. */
  skipped?: true | string;
}

export interface Steps {
  /** Number of steps that run (skipped ones are not counted). */
  total: number;
  /** True when the step is on this path (a caller shared by several paths asks before it begins a step). */
  has: (key: string) => boolean;
  /**
   * Prints the separator and the header of `key`. Steps go forward only; a step that is not marked skipped cannot be passed over, a step marked skipped
   * cannot be begun: both are mistakes of the caller and throw.
   */
  begin: (key: string) => void;
}

export function createSteps(say: (text: string) => void, plan: StepDef[]): Steps {
  const keys = new Set<string>();
  for (const def of plan) {
    if (keys.has(def.key)) {
      throw new Error(`internal: duplicate step key "${def.key}" in the plan`);
    }
    keys.add(def.key);
  }
  const total = plan.filter((d) => d.skipped === undefined).length;
  let next = 0;
  let shown = 0;
  return {
    total,
    has: (key) => keys.has(key),
    begin: (key) => {
      const index = plan.findIndex((d) => d.key === key);
      if (index === -1) {
        throw new Error(`internal: unknown step "${key}" (the plan has ${plan.map((d) => d.key).join(', ')})`);
      }
      if (index < next) {
        throw new Error(`internal: step "${key}" is already passed (steps go forward, in the order of the plan)`);
      }
      const def = plan[index] as StepDef;
      if (def.skipped !== undefined) {
        throw new Error(`internal: step "${key}" is marked as already done, it cannot begin`);
      }
      for (let i = next; i < index; i++) {
        const before = plan[i] as StepDef;
        if (before.skipped === undefined) {
          throw new Error(`internal: step "${before.key}" was never begun before step "${key}"`);
        }
      }
      next = index + 1;
      shown += 1;
      // A short path has nothing worth numbering. Nothing above the very first header of a tracked output.
      if (total >= MIN_NUMBERED_STEPS) {
        const first = shown === 1 && (say as Partial<TrackedSay>).tail?.() === '';
        say(`${first ? '' : blankBefore(say)}  Step ${shown}/${total}   ${def.title}\n`);
      }
    },
  };
}

/** The newline(s) that make exactly one blank line before the next block: none after a header or a blank line, and one at the very start or after a raw (untracked) output. */
export function blankBefore(say: (text: string) => void): string {
  const tail = (say as Partial<TrackedSay>).tail?.();
  if (tail === undefined || tail === '') {
    return '\n';
  }
  if (tail.endsWith('\n\n')) {
    return '';
  }
  return tail.endsWith('\n') ? '\n' : '\n\n';
}
