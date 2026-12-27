// Just enough SemVer for the `accepts` range of the daemon: space-separated comparators (>=, >, <=, <, =, or a bare version), all of which must hold.

type Triple = [number, number, number];

function parse(v: string): Triple {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (m === null) {
    throw new Error(`cannot read "${v}" as a SemVer version (x.y.z)`);
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a: Triple, b: Triple): number {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** True when `version` satisfies every comparator of `range`. Throws, naming it, on a version or a range it cannot read. */
export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  const parts = range.trim().split(/\s+/);
  return parts.every((part) => {
    const m = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(part);
    if (m === null) {
      throw new Error(`cannot read "${part}" in the range "${range}" (expected comparators like ">=1.0.0 <2.0.0")`);
    }
    const c = compare(v, parse(m[2] as string));
    switch (m[1]) {
      case '>=':
        return c >= 0;
      case '>':
        return c > 0;
      case '<=':
        return c <= 0;
      case '<':
        return c < 0;
      default:
        return c === 0;
    }
  });
}

export const majorOf = (version: string): number => parse(version)[0];
