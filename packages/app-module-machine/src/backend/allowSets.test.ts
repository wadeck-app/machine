import { describe, expect, it } from 'vitest';
import { loadSets, setRows } from './allowSets.js';
import { CALLER, NOW, policyOf, rawView, setView, TARGET } from './setSeed.testUtil.js';

// The sets of the Requests page (allow-set-request.md, slice 3): the rows the page shows, computed on the admin machine from the strict parse of the manifest and the policy
// it last signed for the target. Display data and the starting selection only: nothing here adds a right (the page signs what it shows, hard rule 4).

const MACHINE = { uuid: TARGET, name: 'thinkcentre' };
const entries = [
  { id: 'flow-status', shell: 'sh', text: 'flow status', times: 50 },
  { id: 'flow-show', shell: 'sh', text: 'flow show <flowId:name> --json', for: '30d', why: 'show a flow' },
  { id: 'queue-peek', shell: 'sh', text: 'queue peek', stdin: { format: 'json', chars: ['letters', 'digits'], max: '64k' } },
];

describe('setRows', () => {
  it('turns a set into one row: name, tool, caller, 12 hex of the digest, time left on the clock of the machine that holds it', () => {
    const v = setView(entries, { why: 'start of the session' });
    const [row] = setRows([v], undefined, MACHINE, NOW);
    expect(row).toMatchObject({ id: v.id, name: 'task remote', tool: 'task 2026.12.1', peer: CALLER, peerText: 'laptop', why: 'start of the session', secondsLeft: 3600, machine: MACHINE });
    expect(row?.digest).toBe(v.digest.slice(0, 12));
    expect(row?.digest).toHaveLength(12);
  });

  it('says how long ago the set was asked, by the clock of the machine that holds it (the unified table sorts on it)', () => {
    const [row] = setRows([setView(entries, { createdAt: NOW - 300 })], undefined, MACHINE, NOW);
    expect(row?.askedSecondsAgo).toBe(300);
    const [future] = setRows([setView(entries, { createdAt: NOW + 50 })], undefined, MACHINE, NOW);
    expect(future?.askedSecondsAgo).toBe(0);
  });

  it('shows every entry as it would be signed: number, shell, exact text, kind, hint, stdin, status', () => {
    const [row] = setRows([setView(entries)], undefined, MACHINE, NOW);
    expect(row?.entries.map((e) => [e.index, e.shell, e.text, e.kind, e.hintText, e.status, e.pickable])).toEqual([
      [1, 'sh', 'flow status', 'exact', '50 calls', 'new', true],
      [2, 'sh', 'flow show <flowId:name> --json', 'typed', '30d', 'new', true],
      [3, 'sh', 'queue peek', 'exact', 'no hint', 'new', true],
    ]);
    expect(row?.entries[2]?.stdin).toMatchObject({ format: 'json' });
    expect(row?.entries[1]?.why).toBe('show a flow');
  });

  it('a message to an actor can be ticked and says which actor receives it and how that actor is started', () => {
    const view = setView([{ id: 'a', shell: 'sh', text: 'task deliver', actor: 'task' }]);
    const policy = { ...policyOf([]), actors: [{ name: 'task', command: ['/usr/bin/task', 'apply'] }] };
    const [row] = setRows([view], policy, MACHINE, NOW);
    expect(row?.entries[0]).toMatchObject({ pickable: true, selected: true, actor: 'task', actorLine: 'message to actor "task" (not run in a shell), starts ["/usr/bin/task","apply"]' });
    // No policy yet: the actor is not defined. A policy that could not be read: the definition is unknown, never "not defined".
    expect(setRows([view], undefined, MACHINE, NOW)[0]?.entries[0]?.actorLine).toContain('NOT defined on this machine');
    expect(setRows([view], undefined, MACHINE, NOW, 'unreadable')[0]?.entries[0]?.actorLine).toContain('start command not known here');
  });

  it('flags a hint the owner did not decide (permanent, 50 calls or more, more than 7 days) as asked by the caller', () => {
    const [row] = setRows([setView([{ id: 'a', shell: 'sh', text: 'flow status', for: 'permanent' }, { id: 'b', shell: 'sh', text: 'flow list', times: 3 }])], undefined, MACHINE, NOW);
    expect(row?.entries[0]?.flag).toMatch(/permanent/);
    expect(row?.entries[1]?.flag).toBeUndefined();
  });

  it('computes the status of each entry against the policy last signed: already allowed, expired = renew, same command under another shell = different, declined', () => {
    const policy = policyOf([
      { shell: 'sh', command: 'flow status' },
      { shell: 'sh', command: 'flow list', limits: { expiresAt: NOW - 10 } },
      { shell: 'bash', command: 'queue peek' },
    ]);
    const v = setView(
      [
        { id: 'a', shell: 'sh', text: 'flow status' },
        { id: 'b', shell: 'sh', text: 'flow list' },
        { id: 'c', shell: 'sh', text: 'queue peek' },
        { id: 'd', shell: 'sh', text: 'flow show' },
      ],
      { declined: [4] },
    );
    const [row] = setRows([v], policy, MACHINE, NOW);
    expect(row?.entries.map((e) => [e.status, e.pickable])).toEqual([
      ['already-allowed', false],
      ['renew', true],
      ['different', true],
      ['declined', false],
    ]);
    // Every status that is not plain says why, in words the owner reads.
    expect(row?.entries[1]?.note).toMatch(/expired/);
    expect(row?.entries[2]?.note).toMatch(/bash/);
  });

  it('selects by default what is new and says which entries need a look (renew, different) instead of selecting them', () => {
    const policy = policyOf([{ shell: 'sh', command: 'flow list', limits: { expiresAt: NOW - 10 } }, { shell: 'bash', command: 'queue peek' }]);
    const v = setView([{ id: 'a', shell: 'sh', text: 'flow status' }, { id: 'b', shell: 'sh', text: 'flow list' }, { id: 'c', shell: 'sh', text: 'queue peek' }]);
    const [row] = setRows([v], policy, MACHINE, NOW);
    expect(row?.entries.map((e) => e.selected)).toEqual([true, false, false]);
    expect(row?.lookNote).toContain('entry 2 (renew needed)');
    expect(row?.lookNote).toContain('entry 3 (different shell)');
  });

  it('has no look note when every pickable entry is new', () => {
    const [row] = setRows([setView(entries)], undefined, MACHINE, NOW);
    expect(row?.lookNote).toBe('');
  });

  it('an entry the grammar can never allow is refused with the fix, and is neither pickable nor selected', () => {
    const [row] = setRows([setView([{ id: 'a', shell: 'sh', text: 'flow status' }])], policyOf([]), MACHINE, NOW);
    expect(row?.entries[0]?.status).toBe('new');
    const blocked = { ...policyOf([]), deny: [{ shell: 'sh', command: 'flow status' }] } as never;
    const [again] = setRows([setView([{ id: 'a', shell: 'sh', text: 'flow status' }])], blocked, MACHINE, NOW);
    expect(again?.entries[0]).toMatchObject({ status: 'refused', pickable: false, selected: false });
    expect(again?.entries[0]?.note).toMatch(/deny list/);
  });

  it('time left never goes below 0 and follows the clock of the holder, not of this machine', () => {
    const [row] = setRows([setView(entries, { expiresAt: NOW - 5 })], undefined, MACHINE, NOW);
    expect(row?.secondsLeft).toBe(0);
    const [other] = setRows([setView(entries, { expiresAt: NOW + 100 })], undefined, MACHINE, NOW + 40);
    expect(other?.secondsLeft).toBe(60);
  });

  it('keeps hostile display text as text: control characters of a name never reach a row', () => {
    const v = { ...setView(entries), name: 'bad\u001b[31mred', peerName: 'lap\u0007top' };
    const [row] = setRows([v], undefined, MACHINE, NOW);
    expect(JSON.stringify(row)).not.toMatch(/[\u0000-\u001f\u007f]/);
  });
});

describe('loadSets: the sets of the machine that holds them, read through the daemon', () => {
  const view = setView(entries);
  const ask = (answers: Record<string, unknown | Error>) => async (command: string): Promise<unknown> => {
    const a = answers[command];
    if (a instanceof Error) {
      throw a;
    }
    if (a === undefined) {
      throw new Error(`unexpected command ${command}`);
    }
    return a;
  };

  it('own sets: opens them, reads the policy of the machine and returns rows with statuses', async () => {
    const out = await loadSets({ call: ask({ allowSetLocal: { ok: true, op: 'open', sets: [rawView(view)], total: 1 }, allowContext: { ok: true, current: { body: policyOf([{ shell: 'sh', command: 'flow status' }]), signature: 'x' } } }), machine: MACHINE, now: NOW });
    expect(out.setsError).toBe('');
    expect(out.sets).toHaveLength(1);
    expect(out.sets[0]?.entries[0]?.status).toBe('already-allowed');
  });

  it('a daemon older than allow sets says so with the fix, never an empty list', async () => {
    const out = await loadSets({ call: ask({ allowSetLocal: new Error('Unknown command: allowSetLocal') }), machine: MACHINE, now: NOW });
    expect(out.sets).toEqual([]);
    expect(out.setsError).toMatch(/older/);
    expect(out.setsError).toMatch(/machine cli update/);
  });

  it('a refused read names the daemon message', async () => {
    const out = await loadSets({ call: ask({ allowSetLocal: { ok: false, reason: 'unavailable', message: 'allow-sets.json is damaged: delete it' } }), machine: MACHINE, now: NOW });
    expect(out.sets).toEqual([]);
    expect(out.setsError).toContain('allow-sets.json is damaged: delete it');
  });

  it('a set the strict parser refuses is reported, not shown and not hidden', async () => {
    const out = await loadSets({ call: ask({ allowSetLocal: { ok: true, op: 'open', sets: [{ id: 'nope' }], total: 1 }, allowContext: { ok: false, reason: 'no-admin-key', message: 'x' } }), machine: MACHINE, now: NOW });
    expect(out.sets).toEqual([]);
    expect(out.setsError).toMatch(/cannot be read|not shown/);
  });

  it('without the admin key here the sets are listed and the statuses say they were computed without the policy', async () => {
    const out = await loadSets({ call: ask({ allowSetLocal: { ok: true, op: 'open', sets: [rawView(view)], total: 1 }, allowContext: { ok: false, reason: 'no-admin-key', message: 'this machine holds no admin key' } }), machine: MACHINE, now: NOW });
    expect(out.setsError).toBe('');
    expect(out.sets[0]?.statusNote).toMatch(/without the policy/);
    expect(out.sets[0]?.statusNote).toMatch(/admin key/);
  });

  it('says how many sets wait when the answer holds fewer than the machine has', async () => {
    const out = await loadSets({ call: ask({ allowSetLocal: { ok: true, op: 'open', sets: [rawView(view)], total: 4 }, allowContext: { ok: false, reason: 'no-admin-key', message: 'x' } }), machine: MACHINE, now: NOW });
    expect(out.setsError).toMatch(/4 sets/);
  });
});

describe('setRows: command aliases (#374)', () => {
  const aliased = [{ id: 'flow-status', shell: 'sh', text: '<@flow> status', times: 5 }, { id: 'sbx-run', shell: 'sh', text: '<@sbx> run', times: 5 }];
  const policy = { ...policyOf([]), v: 5 as const, aliases: [{ name: 'flow', text: '/opt/bin/flow' }] };

  it('an alias entry keeps its alias form and carries the FULL expansion; an alias the policy does not define is refused and cannot be ticked', () => {
    const [row] = setRows([setView(aliased)], policy, MACHINE, NOW);
    expect(row?.entries.map((e) => [e.text, e.expanded, e.status, e.pickable, e.selected])).toEqual([
      ['<@flow> status', '/opt/bin/flow status', 'new', true, true],
      ['<@sbx> run', undefined, 'refused', false, false],
    ]);
    expect(row?.entries[1]?.note).toContain('machine admin cmd-alias set');
  });
});

// #388: a set may PROPOSE command alias definitions. The row carries each one in full with the entries that use it, and each entry says which aliases it only proposes.
describe('setRows: proposed alias definitions (#388)', () => {
  const FLOW = '/home/wadeck/.nvm/versions/node/v24.22.2/bin/node /home/wadeck/.nvm/versions/node/v24.22.2/bin/flow';
  const proposing = [
    { id: 'flow-status', shell: 'sh', text: '<@flow> status', times: 5 },
    { id: 'flow-show', shell: 'sh', text: '<@flow> show <id:name>', times: 5 },
    { id: 'sbx-run', shell: 'sh', text: '<@sbx> run', times: 5 },
    { id: 'plain', shell: 'sh', text: 'uptime', times: 5 },
  ];
  const aliases = [{ name: 'sbx', text: '/usr/bin/sbx' }, { name: 'flow', text: FLOW }, { name: 'zed', text: '/opt/zed' }];

  it('lists every proposed definition the policy lacks, in FULL, sorted, with the entries that use it; an unused one is a row too (an alias is allowable alone)', () => {
    const [row] = setRows([setView(proposing, { aliases })], policyOf([]), MACHINE, NOW);
    expect(row?.proposedAliases).toEqual([
      { name: 'flow', text: FLOW, usedBy: [1, 2], pickable: true },
      { name: 'sbx', text: '/usr/bin/sbx', usedBy: [3], pickable: true },
      { name: 'zed', text: '/opt/zed', usedBy: [], pickable: true },
    ]);
  });

  it('a name the policy defines with the SAME text is not listed (nothing to sign)', () => {
    const policy = { ...policyOf([]), v: 5 as const, aliases: [{ name: 'zed', text: '/opt/zed' }] };
    const [row] = setRows([setView(proposing, { aliases })], policy, MACHINE, NOW);
    expect(row?.proposedAliases?.map((p) => p.name)).toEqual(['flow', 'sbx']);
  });

  it('an entry that uses a proposed alias is new, tickable, expanded and says which aliases it proposes', () => {
    const [row] = setRows([setView(proposing, { aliases })], policyOf([]), MACHINE, NOW);
    expect(row?.entries.map((e) => [e.status, e.pickable, e.selected, e.proposed, e.expanded])).toEqual([
      ['new', true, true, ['flow'], `${FLOW} status`],
      ['new', true, true, ['flow'], `${FLOW} show <id:name>`],
      ['new', true, true, ['sbx'], '/usr/bin/sbx run'],
      ['new', true, true, undefined, undefined],
    ]);
  });

  it('no policy on record: the same (a first allow of a machine)', () => {
    const [row] = setRows([setView(proposing, { aliases })], undefined, MACHINE, NOW);
    expect(row?.entries[0]).toMatchObject({ status: 'new', pickable: true, proposed: ['flow'] });
  });

  it('a name the policy defines with ANOTHER text refuses the entry, with the fix, and is a refused row (not tickable) with the fix', () => {
    const policy = { ...policyOf([]), v: 5 as const, aliases: [{ name: 'flow', text: '/other/flow' }] };
    const [row] = setRows([setView(proposing, { aliases })], policy, MACHINE, NOW);
    expect(row?.entries[0]).toMatchObject({ status: 'refused', pickable: false, selected: false });
    expect(row?.entries[0]?.note).toContain('machine admin cmd-alias set');
    expect(row?.proposedAliases?.map((p) => [p.name, p.pickable, p.usedBy])).toEqual([['flow', false, [1, 2]], ['sbx', true, [3]], ['zed', true, []]]);
    expect(row?.proposedAliases?.[0]?.note).toContain('machine admin cmd-alias set');
    expect(row?.proposedAliases?.[1]).not.toHaveProperty('note');
  });

  it('a set that proposes nothing has no proposedAliases field', () => {
    const [row] = setRows([setView(entries)], undefined, MACHINE, NOW);
    expect(row && 'proposedAliases' in row).toBe(false);
  });
});
