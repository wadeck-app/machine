import { describe, expect, it } from 'vitest';
import { PEER_RUN_LIMIT_SECONDS, runStoppedByLimitText } from './peerRunLimit.js';

// The stop of a command at the time limit of the peer (MACH-244): the message must carry the value, the machine when known and the way out.
// Long commands are out of scope for machine: the way out is a short command that triggers an event, a task or a flow.

const WAY_OUT = 'start a long job with a short command that triggers an event, a task or a flow (machine only starts things, it does not wait for them)';

describe('runStoppedByLimitText', () => {
  it('the limit is the 60 s of the peer', () => {
    expect(PEER_RUN_LIMIT_SECONDS).toBe(60);
  });
  const rows: Array<[string, string | undefined, string[]]> = [
    ['machine known', 'laptop', ['60 s', 'laptop', WAY_OUT]],
    ['machine unknown', undefined, ['60 s', 'the peer', WAY_OUT]],
  ];
  it.each(rows)('%s: the message names the value, the machine and the way out', (_name, machine, needles) => {
    const text = runStoppedByLimitText(machine);
    for (const needle of needles) expect(text).toContain(needle);
    // What is kept or lost is told too.
    expect(text).toMatch(/output/);
  });
});
