// Prints the slowest test files of a `npm test` log at the end of the CI job, where the tail of the log can be read (MACH-373).
// Usage: node slowest-tests.mjs <tests.log> [count]
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

const [file, count = '30'] = process.argv.slice(2);
if (file === undefined) {
  throw new Error('usage: node slowest-tests.mjs <tests.log> [count]');
}
const rows = [];
let pkg = '?';
for (const line of stripVTControlCharacters(readFileSync(file, 'utf8')).split('\n')) {
  // npm prints "> <package>@<version> test" before each workspace.
  pkg = /^> (\S+)@\S+ test/.exec(line)?.[1] ?? pkg;
  const found = /(src\/\S+\.test\.tsx?) \((\d+) tests?[^)]*\)\s+(\d+)ms/.exec(line);
  if (found !== null) {
    rows.push({ pkg, path: found[1], tests: Number(found[2]), ms: Number(found[3]) });
  }
}
if (rows.length === 0) {
  throw new Error(`no test file line found in ${file}: the reporter output changed`);
}
rows.sort((a, b) => b.ms - a.ms);
const total = rows.reduce((sum, r) => sum + r.ms, 0);
console.log(`slowest test files (${rows.length} files, ${(total / 1000).toFixed(0)} s summed over workers)`);
for (const r of rows.slice(0, Number(count))) {
  console.log(`${(r.ms / 1000).toFixed(1).padStart(7)} s ${String(r.tests).padStart(5)} tests  ${r.pkg} ${r.path}`);
}
