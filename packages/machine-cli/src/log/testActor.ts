import { TEST_ACTOR_COMMAND } from '@wadeck-app/machine-core';

// The test actor built into machine (MACH-331). Passed to `node -e`: no file, no path to resolve, no shell, the same on Linux, macOS and Windows.
const SOURCE = `require('node:readline').createInterface({ input: process.stdin }).on('line', (text) => {
  const { id } = JSON.parse(text);
  process.stdout.write(JSON.stringify({ v: 1, claim: id }) + '\\n' + JSON.stringify({ v: 1, done: id, result: 'applied' }) + '\\n');
});`;

/** The program and arguments to spawn for a signed start command: the reserved one becomes this node running the test actor. */
export function resolveActorCommand(command: readonly string[] | undefined): readonly string[] | undefined {
  return command?.length === 1 && command[0] === TEST_ACTOR_COMMAND ? [process.execPath, '-e', SOURCE] : command;
}
