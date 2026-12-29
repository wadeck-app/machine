import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCommands } from './commands.js';
import { policyRecordFile } from './adminAllow.js';
import { readMachine } from './identity.js';
import { provision } from './testing.js';
import { REMOTE_VIEW_LINE } from './allowedView.js';
import { editRights, type AllowedAnswer, type AllowedEntryUseView, type AllowedMachineView } from './allowedAnswer.js';
import { LastUseStore } from './lastUseStore.js';

// The `allowed` command of the daemon (the Allowed page of the module): the data of `machine allowed <machine>` for every machine, read-only.

type InitializedAnswer = Extract<AllowedAnswer, { initialized: true }>;
// The answer of `allowed` on an initialized machine (fails loudly when the machine says it is not initialized).
const allowedOn = (dir: string): InitializedAnswer => {
  const answer = makeCommands(dir, 'test').allowed();
  if (!answer.initialized) {
    throw new Error(`allowed() says the machine at ${dir} is not initialized: ${answer.message}`);
  }
  return answer;
};
// The machine of the answer matching the predicate (fails loudly when there is none).
const machineWhere = (answer: InitializedAnswer, matches: (m: AllowedMachineView) => boolean): AllowedMachineView => {
  const found = answer.machines.find(matches);
  if (found === undefined) {
    throw new Error(`No machine matches in the answer (machines: ${answer.machines.map((m) => m.name).join(', ')})`);
  }
  return found;
};
// The policy of a machine of the answer (fails loudly when the machine has none).
const policyOf = (machine: AllowedMachineView): NonNullable<AllowedMachineView['policy']> => {
  if (machine.policy === null) {
    throw new Error(`The machine ${machine.name} has no policy in the answer`);
  }
  return machine.policy;
};
// The entry `index` of the first list of the policy of a machine (fails loudly when it is missing).
const entryOf = (machine: AllowedMachineView, index: number): AllowedEntryUseView => {
  const entry = policyOf(machine).lists[0]?.entries[index];
  if (entry === undefined) {
    throw new Error(`The machine ${machine.name} has no entry ${index} in its first list`);
  }
  return entry;
};

let root: string;
let a: string;
let b: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-allowed-cmd-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, [{ shell: 'sh', command: 'ls' }, { shell: 'sh', command: 'uptime', limits: { maxCalls: 3 } }]);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('daemon command allowed', () => {
  it('on the admin machine: the policy signed here for the peer (signed-here, admin) and nothing for itself, with the commands that fill them', async () => {
    const answer = allowedOn(a);
    expect(answer).toMatchObject({ initialized: true, ok: true, self: { name: 'desktop' } });
    const laptop = machineWhere(answer, (m) => m.name === 'laptop');
    expect(laptop).toMatchObject({ isSelf: false, source: 'signed-here', mode: 'admin', policy: { version: 1 } });
    expect(typeof policyOf(laptop).issuedAt).toBe('number');
    expect(policyOf(laptop).lists[0]?.entries).toMatchObject([{ index: 1, shell: 'sh', text: 'ls', lifetime: 'permanent' }, { index: 2, text: 'uptime', maxCalls: 3, lifetime: '3 calls' }]);
    // The counter of a call is only known on the target: no `used` for a policy signed here.
    expect(entryOf(laptop, 1).used).toBeUndefined();
    expect(laptop.remoteViewLine).toBe(REMOTE_VIEW_LINE('laptop'));
    const desktop = machineWhere(answer, (m) => m.name === 'desktop');
    expect(desktop).toMatchObject({ isSelf: true, source: 'installed', policy: null });
    expect(desktop.fillCommand).toContain('machine ');
  });

  it('on the target: its installed policy with the calls left, and the admin machine has no record here', async () => {
    const answer = allowedOn(b);
    const laptop = machineWhere(answer, (m) => m.isSelf);
    expect(laptop).toMatchObject({ name: 'laptop', source: 'installed', mode: 'admin', policy: { version: 1 } });
    expect(entryOf(laptop, 1)).toMatchObject({ used: 0, lifetime: '3 of 3 calls left' });
    const desktop = machineWhere(answer, (m) => !m.isSelf);
    expect(desktop).toMatchObject({ name: 'desktop', source: 'signed-here', policy: null });
    expect(desktop.fillCommand).toContain('machine admin allow desktop -- ');
  });

  it('a policy record that cannot be read is said on that machine with its file and fix, the others still show', async () => {
    const uuid = readMachine(b).uuid;
    writeFileSync(policyRecordFile(a, uuid), '{ not json');
    const answer = allowedOn(a);
    const laptop = machineWhere(answer, (m) => m.name === 'laptop');
    expect(laptop.policy).toBeNull();
    expect(laptop.problem).toMatch(/not a valid policy record/);
    expect(laptop.problem).toContain('only a copy of what the target holds');
  });

  describe('last use, from the usage stats of this machine (last-use.json, spec section 3)', () => {
    const accepted = (seq: number, ts: string, source: string, command: string): string => JSON.stringify({ seq, prev: 'p', hash: 'h', entry: { ts, event: 'accepted', source, id: 'i', shell: 'sh', command } });
    const selfOf = async (): Promise<AllowedMachineView> => machineWhere(allowedOn(b), (m) => m.isSelf);
    const buildStore = (): void => {
      LastUseStore.open(join(b, 'last-use.json'), join(b, 'audit.log')).close();
    };

    it('the installed entries carry their last accepted use, the store says it is complete, an unused entry has none', async () => {
      const admin = readMachine(a).uuid;
      writeFileSync(join(b, 'audit.log'), `${accepted(0, '2026-11-10T10:00:00.000Z', admin, 'ls')}
${accepted(1, '2026-11-20T10:00:00.000Z', admin, 'ls')}
`);
      buildStore();
      const laptop = await selfOf();
      expect(entryOf(laptop, 0).lastUsedAt).toBe(Date.parse('2026-11-20T10:00:00.000Z') / 1000);
      expect(entryOf(laptop, 1).lastUsedAt).toBeUndefined();
      expect(laptop.lastUse).toMatchObject({ complete: true });
      expect(laptop.lastUse?.since).toBeUndefined();
    });

    it('the date survives the deletion of the whole audit log (the point of the store)', async () => {
      const admin = readMachine(a).uuid;
      writeFileSync(join(b, 'audit.log'), `${accepted(0, '2026-11-10T10:00:00.000Z', admin, 'ls')}
`);
      buildStore();
      rmSync(join(b, 'audit.log'));
      const laptop = await selfOf();
      expect(entryOf(laptop, 0).lastUsedAt).toBe(Date.parse('2026-11-10T10:00:00.000Z') / 1000);
    });

    it('a store built from a journal that no longer starts at entry 1 is not complete and says since when', async () => {
      const admin = readMachine(a).uuid;
      writeFileSync(join(b, 'audit.log'), `${accepted(40, '2026-11-10T10:00:00.000Z', admin, 'uptime')}
`);
      buildStore();
      const laptop = await selfOf();
      expect(laptop.lastUse).toMatchObject({ complete: false, since: '2026-11-10T10:00:00.000Z' });
    });

    it('no store yet: said with the file and the fix, no date is shown, never "never used"', async () => {
      const answer = allowedOn(b);
      const laptop = machineWhere(answer, (m) => m.isSelf);
      expect(laptop.lastUse).toBeUndefined();
      expect(entryOf(laptop, 0).lastUsedAt).toBeUndefined();
      expect(answer.warnings.join('\n')).toContain(join(b, 'last-use.json'));
      expect(answer.warnings.join('\n')).toContain('machine daemon');
    });

    it('an empty store (a daemon that started on a machine without audit log): nothing was used, complete', async () => {
      buildStore();
      expect((await selfOf()).lastUse).toMatchObject({ complete: true });
    });

    it('a policy signed here for another machine has no last use: the audit of that machine is on that machine', async () => {
      const laptop = machineWhere(allowedOn(a), (m) => m.name === 'laptop');
      expect(laptop.lastUse).toBeUndefined();
      expect(entryOf(laptop, 0).lastUsedAt).toBeUndefined();
    });
  });

  it('not initialized: says so with the fix instead of an empty page', async () => {
    const empty = join(root, 'empty');
    mkdirSync(empty);
    expect(await makeCommands(empty, 'test').allowed()).toMatchObject({ initialized: false, message: expect.stringContaining('machine') });
  });

  it('never carries the signature of a policy record', async () => {
    const text = JSON.stringify(await makeCommands(a, 'test').allowed());
    expect(text).not.toMatch(/signature/i);
  });
});

describe('who can sign a change of a list (the Allowed page offers actions only where this machine can sign)', () => {
  it('the admin machine can sign the list it signed for another machine; the target that does not hold the admin key cannot change its own installed list', async () => {
    const onAdmin = allowedOn(a);
    expect(machineWhere(onAdmin, (m) => m.name === 'laptop')).toMatchObject({ canEdit: true, editNote: '' });
    const onTarget = allowedOn(b);
    const self = machineWhere(onTarget, (m) => m.isSelf);
    expect(self.canEdit).toBe(false);
    expect(self.editNote).toMatch(/does not hold the admin key/);
    expect(self.editNote).toMatch(/admin machine/);
  });

  it('editRights: mode local says who manages the list and the command; a mode admin machine without the key says to go to the admin machine; nothing to say when nothing is listed', () => {
    expect(editRights({ source: 'installed', mode: 'local', hasAdminKey: true, hasPolicy: true })).toEqual({ canEdit: false, editNote: expect.stringMatching(/policy mode local.*machine policy allow/s) });
    expect(editRights({ source: 'installed', mode: 'admin', hasAdminKey: false, hasPolicy: true })).toEqual({ canEdit: false, editNote: expect.stringMatching(/does not hold the admin key.*admin machine/s) });
    expect(editRights({ source: 'installed', mode: 'admin', hasAdminKey: true, hasPolicy: true })).toEqual({ canEdit: true, editNote: '' });
    expect(editRights({ source: 'signed-here', mode: 'admin', hasAdminKey: true, hasPolicy: true })).toEqual({ canEdit: true, editNote: '' });
    expect(editRights({ source: 'signed-here', mode: 'admin', hasAdminKey: false, hasPolicy: true }).canEdit).toBe(false);
    expect(editRights({ source: 'signed-here', mode: 'admin', hasAdminKey: true, hasPolicy: false })).toEqual({ canEdit: false, editNote: '' });
  });
});
