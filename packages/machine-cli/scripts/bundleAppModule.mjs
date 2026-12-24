// Packages the module (what `npm run bundle` does): the css of the pages, the prebuilt signer extension embedded in the backend, `app-core-cli package .`, then the stub put back.
// The stub is written back whatever happens, so the committed file never keeps a build.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const moduleDir = resolve(here, '..', '..', 'app-module-machine');
const run = (command) => {
  const r = spawnSync(command, { cwd: moduleDir, shell: true, stdio: 'inherit', windowsHide: true });
  return r.status ?? 1;
};

let status = run('npm run css --workspace=@wadeck-app/dsl-lib-machine');
if (status === 0) status = run('node ../machine-cli/scripts/embedAppModuleExtension.mjs');
if (status === 0) status = run('app-core-cli package .');
const stubBack = run('node ../machine-cli/scripts/embedAppModuleExtension.mjs --reset');
if (stubBack !== 0) process.stderr.write('[fail] could not write the extension stub back: src/backend/extensionEmbedded.generated.ts still holds a build, do not commit it\n');
process.exit(status !== 0 ? status : stubBack);
