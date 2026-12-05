// Guard on the generated package, run by publish.yml before the upload: the version is the stamped one (never the 0.0.0 of a development
// build, which would make every installed CLI loop on its auto-update) and the package holds no native file (decision 127: one portable
// package, no launcher; a leftover binary would run unreviewed on every machine).
// Usage: node verify-package.mjs --dir <package folder> --version <expected version>
import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, relative } from 'node:path';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dir = arg('--dir');
const expected = arg('--version');
const fail = (message) => {
  console.error(`verify-package: ${message}`);
  process.exit(1);
};
if (dir === undefined || expected === undefined) fail('usage: node verify-package.mjs --dir <package folder> --version <expected version>');
if (!existsSync(dir)) fail(`the package folder ${dir} is missing: run generate-dist-package.mjs first`);

let version;
try {
  version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
} catch (e) {
  fail(`cannot read ${join(dir, 'package.json')} (${e.message}): the package was not generated`);
}
if (version === '0.0.0' || expected === '0.0.0') fail(`the version is 0.0.0 (a development build): pass the computed version with --version to generate-dist-package.mjs`);
if (version !== expected) fail(`package.json has version ${version}, expected ${expected}: regenerate the package with --version ${expected}`);

const NATIVE_NAME = /\.(exe|dll|node|dylib|so|bin|msi)$/i;
// MZ (Windows), ELF, Mach-O (32/64 bit, both byte orders) and fat binaries.
const magicOf = (head) => {
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return 'Windows executable (MZ)';
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return 'ELF binary';
  const w = head.length >= 4 ? head.readUInt32BE(0) : 0;
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(w)) return 'Mach-O binary';
  return undefined;
};

const problems = [];
const walk = (folder) => {
  for (const entry of readdirSync(folder)) {
    const path = join(folder, entry);
    const rel = relative(dir, path).replace(/\\/g, '/');
    const st = statSync(path);
    if (st.isDirectory()) {
      walk(path);
      continue;
    }
    if (NATIVE_NAME.test(entry)) problems.push(`${rel}: native file by name`);
    const fd = openSync(path, 'r');
    try {
      const head = Buffer.alloc(4);
      const n = readSync(fd, head, 0, 4, 0);
      const kind = magicOf(head.subarray(0, n));
      if (kind !== undefined) problems.push(`${rel}: ${kind} by its first bytes`);
    } finally {
      closeSync(fd);
    }
  }
};
walk(dir);
if (problems.length > 0) fail(`the package holds native files, which it must not (one portable package):\n  ${problems.join('\n  ')}\nremove them from the package sources or from generate-dist-package.mjs`);
console.log(`verify-package: ${dir} is version ${version} and holds no native file`);
