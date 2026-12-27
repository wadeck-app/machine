import { describe, expect, it } from 'vitest';
import { ApplyFailure, type LogApplier } from './logService.js';
import { makeTestCluster, waitFor, type TestCluster } from './logTestCluster.js';

// W3 of awaited-call.md: after the apply, the node sends a signed `log-outcome` to the submitter (through the outbox wire), marks it reported, sends again what was not
// reported at start; the origin hands a received one to its AwaitTracker. log-outcome is implied by enrolment (D-LOG-OUTCOME-IMPLIED): no rights are involved here.

const states = (c: TestCluster, origin: string, id: string): Record<string, string> =>
  Object.fromEntries(((c.m(origin).awaits.read(id)?.view as { result: { machines: { uuid: string; state: string; code: string }[] } } | undefined)?.result.machines ?? []).map((m) => [m.uuid, `${m.state}/${m.code}`]));

async function submit(c: TestCluster, origin: string, topic = 'demo'): Promise<string> {
  const { id } = await c.m(origin).node.submit({ topic, args: { n: 1 } });
  // the await exists before any outcome can arrive: the decision needs several network turns
  c.m(origin).awaits.start({ id, awake: c.ids.map((u) => ({ uuid: u, name: u })), asleep: [] });
  return id;
}

describe('node side: report after the apply', () => {
  it('every other machine reports done/ok to the submitter, marked reported; the submitter sends nothing to itself', async () => {
    const c = makeTestCluster(3, { reports: true });
    const id = await submit(c, 'm1');
    await waitFor(() => c.m('m2').stores.applied.read().results[id]?.reported === true && c.m('m3').stores.applied.read().results[id]?.reported === true, 'm2 and m3 reported');
    // W5: the submitter's own outcome is handed to its tracker by its own apply (nothing travels)
    await waitFor(() => states(c, 'm1', id).m1 === 'applied/ok', 'the own outcome of m1 in its tracker');
    expect(states(c, 'm1', id)).toMatchObject({ m2: 'applied/ok', m3: 'applied/ok', m1: 'applied/ok' });
    expect(c.reports.map((r) => `${r.from}>${r.to}`).sort()).toEqual(['m2>m1', 'm3>m1']);
    expect(c.reports[0]!.body).toMatchObject({ v: 1, proposalId: id, node: c.reports[0]!.from, state: 'done', code: 'ok', divergent: false });
    expect(c.m('m1').stores.applied.read().results[id]?.reported).toBeUndefined();
  });

  it('a refusal travels as refused with its bounded reason; a failure travels with its code and NEVER its text or the child output', async () => {
    const apply = (id: string): LogApplier => ({
      idempotent: true,
      apply: () => {
        if (id === 'm2') {
          return { kind: 'refused', reason: 'no such task', code: 'refused', exit: 10 };
        }
        throw new ApplyFailure('exit code 3: SECRET-STDERR-LINE', { code: 'exit-nonzero', exit: 3 });
      },
    });
    const c = makeTestCluster(3, { reports: true, extraAppliers: (id) => ({ probe: apply(id) }) });
    const id = await submit(c, 'm1', 'probe');
    await waitFor(() => c.reports.length === 2, 'two reports');
    expect(states(c, 'm1', id)).toMatchObject({ m2: 'refused/refused', m3: 'failed/exit-nonzero' });
    const text = JSON.stringify(c.reports.map((r) => r.body));
    expect(text).not.toContain('SECRET');
    expect(c.reports.find((r) => r.from === 'm2')!.body).toMatchObject({ reason: 'no such task', exit: 10 });
    expect(c.reports.find((r) => r.from === 'm3')!.body).not.toHaveProperty('reason');
    expect(c.reports.find((r) => r.from === 'm3')!.body).toMatchObject({ divergent: true, divergentSince: 1 });
  });

  it('the origin is off: the report waits in the outbox (marked reported), and reaches the origin when it is back', async () => {
    let cluster: TestCluster;
    const c = (cluster = makeTestCluster(3, { reports: true, extraAppliers: (id) => ({ probe: { idempotent: true, apply: () => { if (id === 'm2') {
      cluster.sleep('m1');
    } } } }) }));
    const id = await submit(c, 'm1', 'probe');
    await waitFor(() => c.outbox.length > 0, 'a report queued for the sleeping origin');
    expect(states(c, 'm1', id).m2).toBe('awaiting/awaiting');
    await c.wake('m1');
    expect(states(c, 'm1', id).m2).toBe('applied/ok');
    expect(c.m('m2').stores.applied.read().results[id]?.reported).toBe(true);
  });

  it('an outcome not reported (crash between the write and the send) is sent again at start, once, and then marked', async () => {
    const c = makeTestCluster(3, { reports: true });
    const id = await submit(c, 'm1');
    await waitFor(() => c.m('m2').stores.applied.read().results[id]?.reported === true, 'reported');
    const before = c.reports.filter((r) => r.from === 'm2').length;
    const s = c.m('m2').stores.applied;
    const state = s.read();
    const { reported: _r, ...rest } = state.results[id]!;
    s.write({ ...state, results: { ...state.results, [id]: rest } });
    c.restart('m2');
    await waitFor(() => c.m('m2').stores.applied.read().results[id]?.reported === true, 'reported again');
    expect(c.reports.filter((r) => r.from === 'm2').length).toBe(before + 1);
    // the origin got the same outcome twice: the first stands, no conflict
    expect(c.m('m1').awaitAudit.filter((a) => a['event'] === 'log.outcome.conflict')).toHaveLength(0);
    // a restart with everything reported sends nothing
    c.restart('m2');
    await new Promise((r) => setTimeout(r, 50));
    expect(c.reports.filter((r) => r.from === 'm2').length).toBe(before + 1);
  });

  it('an outcome older than outcomeLifetimeSeconds is not reported, and the start says how many', async () => {
    const c = makeTestCluster(3, { reports: true, startAll: true });
    const id = await submit(c, 'm1');
    await waitFor(() => c.m('m2').stores.applied.read().results[id]?.reported === true, 'reported');
    const s = c.m('m2').stores.applied;
    const state = s.read();
    const { reported: _r, ...rest } = state.results[id]!;
    s.write({ ...state, results: { ...state.results, [id]: rest } });
    const before = c.reports.length;
    // the command is now older than the lifetime
    c.settings.outcomeLifetimeSeconds = 1;
    c.clock.seconds += 10;
    c.restart('m2');
    await waitFor(() => c.logs.some((l) => /m2: .*1 outcome\(s\) older than log\.outcomeLifetimeSeconds/.test(l)), 'the too-old warning');
    expect(c.reports.length).toBe(before);
  });

  it('without a report wire the start says that nothing is reported', () => {
    const c = makeTestCluster(1);
    expect(c.logs.some((l) => /no report wire is wired/.test(l))).toBe(true);
  });
});

describe('origin side: the received log-outcome', () => {
  const ok = { v: 1, proposalId: 'p', index: 1, node: 'm2', state: 'done', code: 'ok', divergent: false };
  const bytes = (b: unknown): Uint8Array => Buffer.from(JSON.stringify(b), 'utf8');

  it('a body that names another machine than the signer is refused with the cause', async () => {
    const c = makeTestCluster(3, { reports: true });
    await expect(c.m('m1').node.handle('log-outcome', 'm3', bytes(ok))).rejects.toThrow(/names m2 but the sender is m3/);
  });

  it('an unknown version is audited with its cause, not applied and not an error for the sender', async () => {
    const c = makeTestCluster(3, { reports: true });
    c.m('m1').awaits.start({ id: 'p', awake: [{ uuid: 'm1', name: 'm1' }, { uuid: 'm2', name: 'm2' }], asleep: [] });
    await c.m('m1').node.handle('log-outcome', 'm2', bytes({ v: 2, proposalId: 'p', whatever: 1 }));
    expect(c.m('m1').awaitAudit).toContainEqual(expect.objectContaining({ event: 'log.outcome.rejected', node: 'm2', cause: 'unsupported-version' }));
    expect(states(c, 'm1', 'p').m2).toBe('awaiting/awaiting');
  });

  it('an unknown call is audited unknown-await, a malformed body is refused naming the field', async () => {
    const c = makeTestCluster(3, { reports: true });
    await c.m('m1').node.handle('log-outcome', 'm2', bytes(ok));
    expect(c.m('m1').awaitAudit).toContainEqual(expect.objectContaining({ event: 'log.outcome.rejected', cause: 'unknown-await' }));
    await expect(c.m('m1').node.handle('log-outcome', 'm2', bytes({ ...ok, code: 'free text' }))).rejects.toThrow(/code must be one of/);
    await expect(c.m('m1').node.handle('log-outcome', 'm2', Buffer.from('nope'))).rejects.toThrow(/not valid JSON/);
  });

  it('a machine with no tracker refuses with the cause and the fix', async () => {
    const c = makeTestCluster(2);
    await expect(c.m('m1').node.handle('log-outcome', 'm2', bytes(ok))).rejects.toThrow(/does not track awaited calls.*machine cli update/);
  });
});
