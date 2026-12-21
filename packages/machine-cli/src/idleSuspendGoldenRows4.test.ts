import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { idleDecision, idleResume, type IdleFacts, type IdleResumeRecord } from '@wadeck-app/machine-core';
import { build, DEFAULT_FACTS, DEFAULT_WORLD, newRunDir, registerGoldenHooks, ROWS, SKIPPED_ON_PURPOSE, type World } from './idleSuspendGoldenSupport.js';

// GOLDEN TEST, rows 159 to 212 (excluded) of the table of idleSuspendGoldenSupport.ts: see idleSuspendGolden.test.ts. The table is split over several files so that vitest runs them in parallel workers.
const SLICE = ROWS.slice(159, 212);

registerGoldenHooks();

describe.skipIf(SKIPPED_ON_PURPOSE)('idleSuspendScript on a fake root decides like idleDecision (rows 159+)', () => {
  it.each(SLICE.map((r) => [r.name, r] as const))('%s', (_name, row) => {
    const world: Required<World> = { ...DEFAULT_WORLD, ...row.world };
    const facts: IdleFacts = { ...DEFAULT_FACTS, ...row.facts };
    const expected = idleDecision(facts, world.now, world.minutes, world.rdpMinutes, world.sshMinutes, world.wakeGraceMinutes);
    const dir = newRunDir();
    build(dir, world);
    const r = spawnSync('sh', ['machine-idle-suspend.sh'], { cwd: dir, encoding: 'utf8' });
    expect(r.error, String(r.error)).toBeUndefined();
    expect(r.stderr, 'the script writes nothing to stderr').toBe('');
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout.trim()).toBe(expected.reason);
    // The journal gets the same line (logger -t machine-idle-suspend -- <reason>).
    expect(readFileSync(join(dir, 'logger.log'), 'utf8').trim()).toBe(`-t machine-idle-suspend -- ${expected.reason}`);
    // Suspended exactly when idleDecision says so, by the one command.
    const suspendedFile = join(dir, 'suspended');
    expect(existsSync(suspendedFile)).toBe(expected.suspend);
    if (expected.suspend) {
      expect(readFileSync(suspendedFile, 'utf8').trim()).toBe('--no-block suspend');
    }
    // Decision 113: the record of the resume detection left behind (written at EVERY pass, whatever the verdict) is the one idleResume computes.
    const resumeFile = join(dir, 'fakeroot/run/machine-idle-suspend/resume');
    const wantRecord: IdleResumeRecord = idleResume(facts.resume, world.now, world.wakeGraceMinutes).record;
    expect(readFileSync(resumeFile, 'utf8')).toBe(wantRecord.kind === 'counter' ? `${wantRecord.counter} ${wantRecord.seenAt}\n` : `unreadable ${wantRecord.seenAt}\n`);
    // The state file left behind.
    const stateFile = join(dir, 'fakeroot/run/machine-idle-suspend/since');
    if (expected.state === null) {
      expect(existsSync(stateFile)).toBe(false);
    } else {
      expect(readFileSync(stateFile, 'utf8')).toBe(`${expected.state.since} ${expected.state.last}\n`);
    }
  });
});
