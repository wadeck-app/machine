// violations-suppress-start: shared/no-out-of-repo-path example of an MSYS rewrite in a comment, no path is used
// Git Bash (MSYS) on Windows rewrites an argument that looks like a POSIX path ("/Users/me/x") into the install folder of Git
// ("C:/Program Files/Git/Users/me/x") before the program starts. A command text typed that way is NOT what the user meant, and signing
// or sending it is a mistake that stays silent. Pure detection (no I/O): the front-ends decide to warn or to refuse.
// violations-suppress-end: shared/no-out-of-repo-path

export interface MsysRewrite {
  /** The rewritten argument as it appears in the text. */
  found: string;
  /** The path the user most likely typed (the rest after the Git folder, with its leading slash). */
  original: string;
}

// Start of the text or of an argument (after a space, a quote or an option's "="), then the Git folder, then the rest up to a space or a quote.
const REWRITTEN = /(?<=^|[\s"'=])[A-Za-z]:[\\/]Program Files(?: \(x86\))?[\\/]Git(?:[\\/]([^\s"']*))?/gi;

export function findMsysRewrites(text: string): MsysRewrite[] {
  const out: MsysRewrite[] = [];
  for (const m of text.matchAll(REWRITTEN)) {
    const rest = (m[1] ?? '').replace(/\\/g, '/');
    out.push({ found: m[0], original: `/${rest}` });
  }
  return out;
}

/**
 * The lines of the warning: what happened, why, the two exact fixes with the real value. `retryCommand` is the command line the user
 * meant (with the original path), put after `MSYS_NO_PATHCONV=1`. Empty when nothing was rewritten.
 */
export function msysRewriteLines(finds: readonly MsysRewrite[], retryCommand: string): string[] {
  const first = finds[0];
  if (first === undefined) {
    return [];
  }
  const list = finds.map((f) => `"${f.found}" (you probably typed "${f.original}")`).join(', ');
  return [
    `Git Bash on Windows rewrote an argument of the command before machine received it: ${list}.`,
    'Why: MSYS turns an argument that starts with "/" into a path under the Git install folder.',
    `Fix: run it again with the conversion off: MSYS_NO_PATHCONV=1 ${retryCommand}`,
    `Or double the leading slash of the argument: ${first.original} becomes /${first.original}`,
  ];
}
