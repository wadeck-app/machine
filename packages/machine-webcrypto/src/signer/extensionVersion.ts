// The version of the signer extension, ONE source for the build (scripts/build.mjs), the module (what it expects) and the page (what it compares).
// Shape: `<date>-<counter>-<hash>` like the CalVer of the repo builds (`2026.12.19-415-06297457`): the date and the number of commits of the extension
// sources, plus the first 8 hex of a hash of those sources (so an uncommitted edit changes it too). Chrome's manifest `version` is derived from it.
// No I/O here.

export interface ExtensionVersion {
  /** `YYYY.MM.DD`. */
  date: string;
  /** Commits that touched the extension sources. */
  count: number;
  /** 8 lowercase hex. */
  hash: string;
}

const SHAPE = '2026.12.19-415-06297457';
const PARSE = /^(\d{4})\.(0[1-9]|1[0-2])\.(0[1-9]|[12]\d|3[01])-(\d{1,9})-([0-9a-f]{8})$/;

export function parseExtensionVersion(text: string): ExtensionVersion | null {
  const m = PARSE.exec(text);
  if (m === null) {
    return null;
  }
  return { date: `${m[1]}.${m[2]}.${m[3]}`, count: Number(m[4]), hash: m[5] as string };
}

/** `date` is `YYYY-MM-DD` (what `git log --format=%cs` prints). */
export function formatExtensionVersion(parts: { date: string; count: number; hash: string }): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(parts.date)) {
    throw new Error(`the extension version date "${parts.date}" is not YYYY-MM-DD`);
  }
  if (!Number.isInteger(parts.count) || parts.count < 1) {
    throw new Error(`the extension version counter "${parts.count}" is not a positive integer: no commit touches the extension sources yet`);
  }
  if (!/^[0-9a-f]{8}$/.test(parts.hash)) {
    throw new Error(`the extension version hash "${parts.hash}" is not 8 lowercase hex`);
  }
  const version = `${parts.date.replace(/-/g, '.')}-${parts.count}-${parts.hash}`;
  if (parseExtensionVersion(version) === null) {
    throw new Error(`"${version}" is not an extension version (expected like ${SHAPE})`);
  }
  return version;
}

/** The Chrome manifest `version` (1 to 4 integers, each 0..65535): `year.monthday.counter`, e.g. `2026.1219.415`. Monotonic with the date, then the counter. */
export function manifestVersionOf(version: string): string {
  const parsed = parseExtensionVersion(version);
  if (parsed === null) {
    throw new Error(`"${version}" is not an extension version: expected like ${SHAPE} (date, counter, hash)`);
  }
  if (parsed.count > 65535) {
    throw new Error(`the counter ${parsed.count} is over 65535, the limit of a Chrome manifest version: change the scheme of the extension version (spec browser-signer-extension.md, extension version)`);
  }
  const [year, month, day] = parsed.date.split('.') as [string, string, string];
  return `${Number(year)}.${Number(month + day)}.${parsed.count}`;
}
