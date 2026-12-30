import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ACTOR_SETTINGS, TEST_ACTOR_COMMAND, type ActorQueueStep } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { ActorHost } from './actorHost.js';
import { resolveActorCommand } from './testActor.js';

const dir = mkdtempSync(join(tmpdir(), 'machine-test-actor-'));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the test actor built into machine (MACH-331)', () => {
  it('resolves the reserved start command to this node, and leaves every other command alone', () => {
    expect(resolveActorCommand([TEST_ACTOR_COMMAND])?.[0]).toBe(process.execPath);
    expect(resolveActorCommand(['node', 'task.js'])).toEqual(['node', 'task.js']);
    expect(resolveActorCommand(undefined)).toBeUndefined();
  });

  it('claims and applies a message, started without a shell', async () => {
    const results: string[] = [];
    let done = (): void => {};
    const finished = new Promise<void>((r) => (done = r));
    const host = new ActorHost({
      configDir: dir,
      definition: () => resolveActorCommand([TEST_ACTOR_COMMAND]),
      gate: () => ({ ok: true }),
      settings: () => DEFAULT_ACTOR_SETTINGS,
      log: (line) => results.push(line),
      onStep: (_actor, step: ActorQueueStep) => {
        if (step.removed !== undefined) {
          results.push(step.removed.result);
          done();
        }
      },
    });
    host.enqueue('machine-test', { id: 'p1', index: 1, command: 'test message', at: 0, author: 'x', catchup: false });
    await finished;
    await host.stop();
    expect(results).toEqual(['applied']);
  });
});
