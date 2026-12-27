import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { allCommandIds } from './cliHelp.js';
import { PARITY } from './parityMap.js';

// P0 of app-module-parity.md: a CLI command without an entry in parityMap.ts fails the build, so the module is kept up to date with the CLI.

const here = dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = join(here, '..', '..', 'app-module-machine', 'src', 'backend');
const CLI_FILE = join(here, 'cli.ts');
const HOW = 'add it to parityMap.ts: module route, or cli-only with a reason, or planned with the spec item';

function readText(file: string, what: string): string {
  try {
    // A Windows checkout may use CRLF line endings: the parsers below split on LF.
    return readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  } catch (e) {
    throw new Error(`parity guard cannot read ${what} (${file}): ${(e as Error).message}. Run the test from a full checkout (packages/app-module-machine and packages/machine-cli side by side)`);
  }
}

// The route paths registered by the backend: every `registerRoute('<METHOD>', '<path>'` of a non-test source file of the backend folder.
function backendRoutes(): Set<string> {
  let files: string[];
  try {
    files = readdirSync(BACKEND_DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  } catch (e) {
    throw new Error(`parity guard cannot list the backend folder (${BACKEND_DIR}): ${(e as Error).message}`);
  }
  if (files.length === 0) {
    throw new Error(`parity guard found no source file in ${BACKEND_DIR}`);
  }
  const routes = new Set<string>();
  for (const f of files) {
    const text = readText(join(BACKEND_DIR, f), `backend file ${f}`);
    for (const m of text.matchAll(/registerRoute\(\s*'(?:GET|POST|PUT|PATCH|DELETE)'\s*,\s*'(\/[^']*)'/g)) routes.add(m[1] as string);
  }
  if (routes.size === 0) {
    throw new Error(`parity guard found no registerRoute call in ${BACKEND_DIR}: the route registrations moved, update parity.test.ts`);
  }
  return routes;
}

describe('parity guard: CLI commands against the app module', () => {
  const ids = allCommandIds();

  it('every command of the CLI help has an entry', () => {
    const missing = ids.filter((id) => !(id in PARITY));
    expect(missing, missing.map((id) => `"machine ${id}" has no parity entry: ${HOW}`).join('\n')).toEqual([]);
  });

  it('no entry names a command that no longer exists', () => {
    const stale = Object.keys(PARITY).filter((id) => !ids.includes(id));
    expect(stale, stale.map((id) => `parityMap.ts entry "${id}" is not a command of the CLI help any more: remove it (or rename it if the command was renamed)`).join('\n')).toEqual([]);
  });

  it('every module route is registered in the backend', () => {
    const routes = backendRoutes();
    const bad: string[] = [];
    for (const [id, p] of Object.entries(PARITY)) {
      if (p.kind !== 'module') {
        continue;
      }
      if (p.route.length === 0) {
        bad.push(`"${id}": module entry without a route`);
      }
      for (const r of p.route) if (!routes.has(r)) {
        bad.push(`"${id}": route "${r}" is not registered in app-module-machine/src/backend (registered: ${[...routes].sort().join(', ')})`);
      }
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('every reason is a sentence of at least 15 characters', () => {
    const bad: string[] = [];
    for (const [id, p] of Object.entries(PARITY)) {
      if (p.kind === 'planned' && p.item.trim().length === 0) {
        bad.push(`"${id}": planned entry without the spec item`);
      }
      const reason = p.kind === 'module' ? undefined : p.reason;
      if (reason !== undefined && reason.trim().length < 15) {
        bad.push(`"${id}": reason is too short (${JSON.stringify(reason)}): say why in at least 15 characters`);
      }
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('the command list covers the global help text of cli.ts', () => {
    const whole = readText(CLI_FILE, 'cli.ts').split('const HELP = ' + String.fromCharCode(96))[1]?.split('\n' + String.fromCharCode(96) + ';')[0];
    const help = whole?.split('\nCommands:\n')[1]?.split('\nHelp:\n')[0];
    if (help === undefined) {
      throw new Error('parity guard cannot find the "Commands:" section of the HELP constant in cli.ts: update parity.test.ts');
    }
    const groups = ['admin', 'peer', 'startup', 'discovery', 'cli', 'policy', 'install', 'audit'];
    const seen = new Set<string>();
    for (const line of help.split('\n')) {
      const m = /^ {2}([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/.exec(line);
      if (m === null) {
        continue;
      }
      const first = m[1] as string;
      const second = m[2];
      seen.add(groups.includes(first) && second !== undefined ? `${first} ${second}` : first);
    }
    expect(seen.size, 'the Commands section of the help was not parsed: ' + [...seen].join(', ')).toBeGreaterThan(40);
    const unknown = [...seen].filter((id) => !ids.includes(id));
    expect(unknown, unknown.map((id) => `"machine ${id}" is in the global help of cli.ts but not in the command list of cliHelp.ts (allCommandIds): add it there, then ${HOW}`).join('\n')).toEqual([]);
  });
});
