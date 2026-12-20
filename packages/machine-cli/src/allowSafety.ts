import { entryExpansion, isTyped, type CommandAlias, type PolicyEntry } from '@wadeck-app/machine-core';

// "What a type cannot make safe" (typed-parameters.md): programs and options for which even a perfectly validated value does not make a typed
// entry safe. Signing such a typed entry is allowed (the owner decides) but is announced loudly before the passphrase prompt.

interface Rule {
  /** The program, lower-case, without directory or `.exe`, `.cmd`, `.bat`, `.ps1`. */
  program: string;
  /** The second word is one of these (absent: not tested). */
  subs?: string[];
  /** One of these words (or the flag before `=`) is present anywhere after the program. */
  options?: string[];
  /** Both the sub-command (any of `subs`) and one option (any of `options`) are needed. */
  both?: boolean;
  /** Any use of the program. */
  any?: boolean;
  why: string;
}

const SCRIPT = 'the clean value runs a script, a hook, a YAML file or a repository configuration';
const EXECUTES = 'an option or program that executes or writes';
const STORES = 'a daemon stores the value as a shell command and runs it later';
const RELAYS = 'it relays the command, widens rights, or pre-answers a security prompt';
const SECRET = 'a secret on a command line ends in the audit log';
const DAMAGE = 'the damage is the missing parameter';
const REWRITES = 'the tool rewrites its own arguments, so the validated value is not what runs: fixed templates only';

const RULES: Rule[] = [
  { program: 'npm', subs: ['run', 'test', 'install'], why: SCRIPT },
  { program: 'git', subs: ['pull'], why: SCRIPT },
  { program: 'git', options: ['-C'], why: SCRIPT },
  { program: 'docker', subs: ['compose'], options: ['-f'], both: true, why: SCRIPT },
  { program: 'git', options: ['-c', '--upload-pack'], why: EXECUTES },
  { program: 'find', options: ['-exec'], why: EXECUTES },
  { program: 'tar', options: ['--to-command'], why: EXECUTES },
  { program: 'zip', options: ['-TT'], why: EXECUTES },
  { program: 'curl', options: ['-o'], why: EXECUTES },
  { program: 'wget', options: ['-e'], why: EXECUTES },
  { program: 'ssh', options: ['-o'], why: EXECUTES },
  { program: 'ethtool', options: ['-f'], why: EXECUTES },
  { program: 'ip', subs: ['netns'], options: ['exec'], both: true, why: EXECUTES },
  { program: 'docker', subs: ['run', 'exec'], why: EXECUTES },
  { program: 'sudo', any: true, why: EXECUTES },
  { program: 'node', options: ['-e'], why: EXECUTES },
  { program: 'npx', any: true, why: EXECUTES },
  { program: 'orch', subs: ['add', 'edit', 'exec'], why: STORES },
  { program: 'queue', subs: ['sub'], options: ['--command'], both: true, why: STORES },
  { program: 'flow', subs: ['worker'], options: ['--command'], both: true, why: STORES },
  { program: 'agent-browser', subs: ['eval'], why: STORES },
  { program: 'machine', subs: ['run'], why: RELAYS },
  { program: 'machine', subs: ['admin', 'policy'], options: ['allow'], both: true, why: RELAYS },
  { program: 'machine', subs: ['join'], options: ['--yes-final-code'], both: true, why: RELAYS },
  { program: 'tool', options: ['--token', '--invite'], why: SECRET },
  { program: 'queue', subs: ['dlq'], options: ['clear'], both: true, why: DAMAGE },
  { program: 'task', subs: ['delete'], options: ['--all'], both: true, why: DAMAGE },
  { program: 'orch', subs: ['stop'], options: ['--kill-jobs'], both: true, why: DAMAGE },
  { program: 'orch', subs: ['exec'], why: REWRITES },
  { program: 'agent-browser', any: true, why: REWRITES },
];

const programName = (word: string): string => {
  const base = (word.split('/').at(-1) as string).split('\\').at(-1) as string;
  const lower = base.toLowerCase();
  return ['.exe', '.cmd', '.bat', '.ps1'].find((ext) => lower.endsWith(ext)) ? lower.slice(0, lower.lastIndexOf('.')) : lower;
};

/**
 * The text every check below reads: the template of a typed entry AFTER expansion of its command aliases (command-aliases.md section 3, T-143), so that `<@x>`
 * is never taken for the program and no rule is skipped. An alias that is not in the table is an error, never a silent pass.
 */
function expandedTemplate(entry: PolicyEntry, aliases: readonly CommandAlias[]): string {
  const expansion = entryExpansion(entry, aliases);
  if (expansion === undefined) {
    throw new Error(`the entry ${JSON.stringify(entry.template)} uses an unknown command alias <@name>: the safety checks cannot read it. Define the alias first (machine admin cmd-alias set). Nothing was signed`);
  }
  return expansion.text;
}

/** Programs that run a script given as their first non-flag word: the rules are tested on the script too (`node /x/flow worker --command` is `flow worker --command`). */
const SCRIPT_RUNNERS = ['node', 'bash', 'sh'];

/** The flag of a word: the part before `=`. */
const flagOf = (word: string): string => (word.includes('=') ? word.slice(0, word.indexOf('=')) : word);

/**
 * The warnings (each starts with `[warn]`) for a TYPED entry whose fixed words name one of the cases a type cannot make safe; none for an exact
 * entry. The program is the first word. `tool` stands for any program: `--token` and `--invite` are checked on every program, and
 * `credentials <user> <pass>` on every program too.
 */
export function unsafeTypedWarnings(entry: PolicyEntry, aliases: readonly CommandAlias[] = []): string[] {
  if (!isTyped(entry)) {
    return [];
  }
  const template = expandedTemplate(entry, aliases);
  const words = template.split(' ').map((w) => (w.startsWith('<') ? '' : w.includes('=<') ? `${flagOf(w)}` : w));
  const [first = '', ...after] = words;
  const program = programName(first);
  const rest = after.filter((w) => w.length > 0);
  const found = new Set<string>();
  const check = (name: string, args: string[]): void => {
    for (const rule of RULES) {
      if (rule.program !== name && !(rule.program === 'tool' && rule.options !== undefined)) {
        continue;
      }
      const subOk = rule.subs === undefined || args.slice(0, 1).some((w) => (rule.subs as string[]).includes(w));
      const optionOk = rule.options === undefined || args.some((w) => (rule.options as string[]).includes(flagOf(w)));
      const ok = rule.any === true ? true : rule.both === true ? subOk && optionOk : rule.subs !== undefined && rule.options === undefined ? subOk : optionOk;
      if (ok) {
        found.add(rule.why);
      }
    }
  };
  check(program, rest);
  // `node /opt/flow worker --command <c>`: the program is node, the tool is the script. Its basename is tested with the words that follow it.
  if (SCRIPT_RUNNERS.includes(program)) {
    const at = rest.findIndex((w) => w.length > 0 && !w.startsWith('-'));
    const script = at < 0 ? undefined : rest[at];
    if (script !== undefined && script.includes('/')) {
      check(programName(script), rest.slice(at + 1));
    }
  }
  // `credentials <user> <pass>`: a secret as a value, whatever the program.
  if (rest.includes('credentials')) {
    found.add(SECRET);
  }
  return [
    ...[...found].map((why) => `[warn] this typed entry is on a case a type cannot make safe (${why}): a clean value does not make it safe. Prefer an exact entry (the whole command written by you), or do not allow it. It is signed anyway if you confirm\n`),
    ...pathSecretWarnings(template),
  ];
}

// Path placeholders: a token that starts with `/` and holds a placeholder (`/home/x/<d:date>.log`). Hard refusal at signing unless the program and
// every flag are on this short read-only list. Works on the template text (words split on spaces), so it does not depend on the token parser.

interface PathProgram {
  /** The short flag letters allowed (a cluster such as `-la` is read letter by letter). */
  letters: string;
  /** Letters that take a value (the next word, or the rest of the cluster). */
  valued: string;
  /** The program needs a fixed `--` before its word placeholder. */
  dashDash?: boolean;
}

const PATH_PROGRAMS: Record<string, PathProgram> = {
  ls: { letters: 'latSh1r', valued: '' },
  tail: { letters: 'ncq', valued: 'nc' },
  head: { letters: 'ncq', valued: 'nc' },
  cat: { letters: '', valued: '' },
  wc: { letters: 'lwcm', valued: '' },
  grep: { letters: 'incFwvm', valued: 'm', dashDash: true },
};

const PATH_FIX = 'allow the exact command instead, or remove the path placeholder';
const SECRET_PARTS = ['_secrets_', '.ssh', '.env', '.gnupg', '.aws'];
const isPathToken = (word: string): boolean => word.startsWith('/') && word.includes('<');

/**
 * The refusal (a sentence naming the program or the flag and the fix) for a typed entry text that holds a path placeholder on a program or flag outside the
 * short list; undefined when there is no path placeholder or everything is on the list.
 */
export function pathPrefixRefusal(template: string): string | undefined {
  const words = template.split(' ').filter((w) => w.length > 0);
  const pathWord = words.find(isPathToken);
  if (pathWord === undefined) {
    return undefined;
  }
  const refuse = (what: string): string => `the entry holds the path placeholder "${pathWord}", and ${what}: ${PATH_FIX}`;
  const [first = '', ...rest] = words;
  const program = programName(first);
  const allowed = PATH_PROGRAMS[program];
  if (allowed === undefined) {
    return refuse(`"${program}" is not allowed with a path placeholder (only ls, tail, head, cat, wc and grep are, with a few flags)`);
  }
  let afterDashDash = false;
  let patternSeen = false;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] as string;
    if (isPathToken(word)) {
      continue;
    }
    if (afterDashDash) {
      // The first word after `--` is the grep pattern; no other word placeholder (a second one would be a file name).
      if (word.includes('<') && patternSeen) {
        return refuse(`the word placeholder "${word}" is not the pattern of ${program}`);
      }
      patternSeen = true;
      continue;
    }
    if (word === '--' && allowed.dashDash === true) {
      afterDashDash = true;
      continue;
    }
    if (word.startsWith('-') && word.length > 1) {
      const flag = flagOf(word);
      if (flag.startsWith('--')) {
        return refuse(`the flag ${flag} of "${program}" is not allowed (never a long flag)`);
      }
      for (let k = 1; k < flag.length; k++) {
        const letter = flag[k] as string;
        if (allowed.valued.includes(letter) && /^[0-9]*$/.test(flag.slice(k + 1))) {
          // Valued flag: the rest of the cluster is the value, else the next word (a placeholder or a number, never a flag or the path).
          if (k + 1 === flag.length && i + 1 < rest.length && !isPathToken(rest[i + 1] as string) && !(rest[i + 1] as string).startsWith('-')) {
            i++;
          }
          break;
        }
        if (!allowed.letters.includes(letter)) {
          return refuse(`the flag -${letter}${flag.length > 2 ? ` (in "${word}")` : ''} of "${program}" is not allowed (allowed: ${allowed.letters.length === 0 ? 'none' : [...allowed.letters].map((c) => `-${c}`).join(' ')})`);
        }
      }
      continue;
    }
    if (word.includes('<')) {
      return refuse(allowed.dashDash === true ? `the word placeholder "${word}" must come right after a fixed -- (and after the flags)` : `the word placeholder "${word}" would sit next to it without being the value of an allowed flag`);
    }
  }
  if (allowed.dashDash === true && !afterDashDash) {
    return refuse(`${program} needs a fixed -- before its pattern (otherwise the value could be read as a flag)`);
  }
  return undefined;
}

/** Throws the refusal (nothing is signed) when a TYPED entry holds a path placeholder outside the short read-only list; an exact entry is never concerned. */
export function refuseUnsafePathTokens(entry: PolicyEntry, aliases: readonly CommandAlias[] = []): void {
  if (!isTyped(entry)) {
    return;
  }
  const refusal = pathPrefixRefusal(expandedTemplate(entry, aliases));
  if (refusal !== undefined) {
    throw new Error(`refused: ${refusal}. Nothing was signed`);
  }
}

/** The warnings for a path placeholder whose fixed part names a place that usually holds secrets. */
export function pathSecretWarnings(template: string): string[] {
  const out: string[] = [];
  for (const word of template.split(' ').filter(isPathToken)) {
    const fixed = word.replace(/<[^>]*>/g, '\0');
    for (const part of SECRET_PARTS) {
      if (fixed.includes(part)) {
        out.push(`[warn] the path "${word}" holds "${part}": a value chosen by the caller can reach a secret there. Prefer an exact entry, or a path that holds no secret. It is signed anyway if you confirm\n`);
      }
    }
  }
  return out;
}
