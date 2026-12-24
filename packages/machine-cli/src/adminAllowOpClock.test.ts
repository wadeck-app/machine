import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OP_DEFAULT_WINDOW_SECONDS, SKEW_SECONDS, type SignedPolicyOp } from '@wadeck-app/machine-core';
import { runAllow } from './adminAllow.js';
import type { DistributionReport } from './distribute.js';
import { readMachine } from './identity.js';
import { noteOpsLevel } from './opsCapabilityStore.js';
import { fakePeer, opStatusReply } from './opsTesting.js';
import { acknowledgeSignedPolicies, provision } from './testing.js';

// MACH-240 (a): the date that orders an allow against every other write of the command (`issuedAt`, the `at` of the write) is the clock of the machine that signs, read when the
// op is built: never a date of the cached policy, never the date of the last op, never rounded to a window. The extension and the target bound it against their own clocks.

let root: string;
let a: string;
let pass: string;
let uuid: string;
const realNow = (): number => Math.floor(Date.now() / 1000);

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-allowclock-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: 'sh', command: 'echo listed' }]);
  uuid = readMachine(b).uuid;
  noteOpsLevel(a, { target: uuid, level: 1, source: 'op-status', now: realNow() - 5, writes: true });
});
afterEach(() => {
  acknowledgeSignedPolicies(false);
  rmSync(root, { recursive: true, force: true });
});

const direct = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, direct: [{ toUuid: uuid, toName: 'laptop', kind: 'policy-op', outcome: 'installed', ms: 4 }] });

async function allowAt(clock: () => number, command = 'echo hello'): Promise<SignedPolicyOp> {
  const sent: SignedPolicyOp[] = [];
  await runAllow(a, {
    reference: 'laptop', mode: 'allow', command, shell: 'sh',
    prompt: async () => pass, ask: async () => 'y', say: () => {}, warn: () => {}, detail: () => {},
    now: clock, withSession: fakePeer(opStatusReply(), false).runner, distributeOp: async (op: SignedPolicyOp) => (sent.push(op), direct()),
  });
  expect(sent).toHaveLength(1);
  return sent[0] as SignedPolicyOp;
}

describe('the date of an allow op is the clock of the signing machine', () => {
  it('issuedAt = notBefore = the clock read when the op is built, the window starts there', async () => {
    const clock = realNow() + 50;
    const op = await allowAt(() => clock);
    expect(op.body.issuedAt).toBe(clock);
    expect(op.body.notBefore).toBe(clock);
    expect(op.body.notAfter).toBe(clock + OP_DEFAULT_WINDOW_SECONDS);
  });

  it('a clock that moved between two allows moves the date with it (nothing is cached or reused)', async () => {
    const t = realNow();
    const first = await allowAt(() => t, 'echo one');
    const second = await allowAt(() => t + 90, 'echo two');
    expect(second.body.issuedAt - first.body.issuedAt).toBe(90);
  });

  it('a clock far ahead is NOT silently corrected here: the op carries it and the extension and the target refuse it by name (clock-ahead)', async () => {
    const ahead = await allowAt(() => realNow() + SKEW_SECONDS + 500);
    expect(ahead.body.issuedAt).toBeGreaterThan(realNow() + SKEW_SECONDS);
  });
});
