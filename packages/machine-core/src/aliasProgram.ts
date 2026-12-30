// The program of a command alias (the first word of its text) must be written in the fixed-word grammar of a typed entry (template.ts FIXED_CHARS) and in ONE
// word: a path with a space is cut by the single-space split, a `~` (8.3 name), `\`, `(` or a quote is never a fixed word. Such an alias could be signed and then
// never match. The fix is a link with a plain path (tool-applier-contract.md section 10). Pure, no I/O. Out of scope: whether the target is writable by a non admin.

const PROGRAM_CHARS = /^[A-Za-z0-9._/:@+-]+$/;
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const lastSegment = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

/** Why the program of an alias text can never match, with the exact command of the link to create and the text to use instead; undefined when it is fine. */
export function aliasProgramProblem(text: string): string | undefined {
  const words = text.split(' ');
  const first = words[0] as string;
  let program = first;
  let why: string | undefined;
  // violations-suppress: shared/no-out-of-repo-path example Windows path in a comment, no path is used
  // A Windows program always has an extension: a drive path whose last word has none, followed by a path-like word, is a path cut at a space (`C:/Program Files/...`).
  if (DRIVE_PATH.test(first) && !lastSegment(first).includes('.')) {
    const end = words.findIndex((w, i) => i > 0 && lastSegment(w).includes('.'));
    if (end > 0 && !/^[-/\\<]/.test(words[1] as string) && !DRIVE_PATH.test(words[1] as string)) {
      program = words.slice(0, end + 1).join(' ');
      why = 'the path holds a space (the text is split on spaces)';
    }
  }
  if (why === undefined) {
    if (PROGRAM_CHARS.test(first)) {
      return undefined;
    }
    why = `the path holds characters a fixed word cannot hold (${JSON.stringify([...new Set(first.replace(/[A-Za-z0-9._/:@+-]/g, ''))].join(''))}; a fixed word is letters, digits and . _ / : @ + -)`;
  }
  const windows = DRIVE_PATH.test(program);
  const slash = program.replace(/\\/g, '/');
  const dir = slash.slice(0, slash.lastIndexOf('/'));
  const file = slash.slice(slash.lastIndexOf('/') + 1);
  const label = lastSegment(dir).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'tool';
  // violations-suppress: shared/no-out-of-repo-path link location suggested to the user in the advice text, never opened here
  const link = windows ? `C:/ProgramData/machine/${label}` : `/opt/machine/${label}`;
  const command = windows
    ? `mklink /J ${link.replace(/\//g, '\\')} "${dir.replace(/\//g, '\\')}"`
    : `ln -s '${dir}' ${link}`;
  const rest = words.slice(program.split(' ').length);
  const use = [`${link}/${file}`, ...rest].join(' ');
  return `the program ${JSON.stringify(program)} can never match a typed entry: ${why}. Create a link with a plain path on the target machine${windows ? ' (the folder C:\\ProgramData\\machine must exist)' : ' (the folder /opt/machine must exist)'}: ${command}; then set the alias to ${JSON.stringify(use)}`;
}
